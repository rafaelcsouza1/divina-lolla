"""Pedidos e contas de clientes.

Ao contrário do catálogo, nada daqui vai para o GitHub: o repositório é
público, e estes são dados pessoais. Tudo vive num Postgres apontado por
DATABASE_URL, que só é acionado quando alguém compra, entra na conta,
acompanha um pedido, marca um favorito, pede aviso de volta ou abre a página Pedidos do painel.

Dois grupos de rotas:
  /loja/api/...     públicas, chamadas pelo site (outro domínio, via CORS)
  /api/orders...    do operador, protegidas pela senha do painel
"""
import csv
import hashlib
import io
import os
import re
import secrets
import threading
import time
from collections import deque
from contextlib import contextmanager
from datetime import datetime, timezone

from flask import Blueprint, Response, jsonify, request
from werkzeug.security import check_password_hash, generate_password_hash

STATUS = {
    "efetuado": "Pedido efetuado",
    "producao": "Em produção",
    "entrega": "Em entrega",
    "entregue": "Entregue",
    "cancelado": "Cancelado",
}

MAX_ITENS = 50
MAX_QTD = 99
MAX_FAVORITOS = 300
SENHA_MIN = 8
SESSAO_DIAS = 90
POR_PAGINA = 50

ORIGENS = {
    o.strip().rstrip("/") for o in os.environ.get(
        "LOJA_ORIGENS",
        "https://divinalollaacessorios.com.br,https://www.divinalollaacessorios.com.br",
    ).split(",") if o.strip()
}

loja = Blueprint("loja", __name__, url_prefix="/loja/api")
operador = Blueprint("operador", __name__, url_prefix="/api")

# app.py informa como ler o catálogo; importar daqui criaria um ciclo.
_ler_catalogo = None
_ajustar_estoque = None


def registrar(app, ler_catalogo, ajustar_estoque):
    global _ler_catalogo, _ajustar_estoque
    _ler_catalogo = ler_catalogo
    _ajustar_estoque = ajustar_estoque
    app.register_blueprint(loja)
    app.register_blueprint(operador)


# ─── Erros ────────────────────────────────────────────────────────────────────
class Falha(Exception):
    """Erro com mensagem pronta para mostrar na tela."""

    def __init__(self, mensagem, status=400, **extra):
        super().__init__(mensagem)
        self.corpo = {"ok": False, "error": mensagem, **extra}
        self.status = status


@loja.errorhandler(Falha)
@operador.errorhandler(Falha)
def _falha(e):
    return jsonify(e.corpo), e.status


# ─── Banco ────────────────────────────────────────────────────────────────────
ESQUEMA = """
CREATE TABLE IF NOT EXISTS customers (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name          text NOT NULL,
    email         text UNIQUE,
    phone         text UNIQUE,
    password_hash text NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    CHECK (email IS NOT NULL OR phone IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash  text PRIMARY KEY,
    customer_id bigint NOT NULL REFERENCES customers ON DELETE CASCADE,
    expires_at  timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_customer ON sessions (customer_id);
CREATE TABLE IF NOT EXISTS orders (
    id           bigint GENERATED ALWAYS AS IDENTITY (START WITH 1001) PRIMARY KEY,
    public_token text NOT NULL UNIQUE,
    request_id   text NOT NULL UNIQUE,
    customer_id  bigint REFERENCES customers ON DELETE SET NULL,
    name         text NOT NULL,
    phone        text NOT NULL,
    notes        text NOT NULL DEFAULT '',
    status       text NOT NULL DEFAULT 'efetuado',
    total_cents  bigint NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS orders_customer ON orders (customer_id, id DESC);
CREATE INDEX IF NOT EXISTS orders_status ON orders (status, id DESC);
CREATE TABLE IF NOT EXISTS order_items (
    order_id    bigint NOT NULL REFERENCES orders ON DELETE CASCADE,
    position    int NOT NULL,
    product_id  text NOT NULL,
    name        text NOT NULL,
    image       text NOT NULL DEFAULT '',
    price_cents bigint,
    quantity    int NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (order_id, position)
);
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS stock_taken int NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS order_events (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id   bigint NOT NULL REFERENCES orders ON DELETE CASCADE,
    status     text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_events_order ON order_events (order_id, id);
CREATE TABLE IF NOT EXISTS favorites (
    customer_id bigint NOT NULL REFERENCES customers ON DELETE CASCADE,
    product_id  text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (customer_id, product_id)
);
CREATE TABLE IF NOT EXISTS restock_requests (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    product_id   text NOT NULL,
    product_name text NOT NULL,
    customer_id  bigint REFERENCES customers ON DELETE SET NULL,
    name         text NOT NULL,
    email        text,
    phone        text,
    created_at   timestamptz NOT NULL DEFAULT now(),
    notified_at  timestamptz,
    CHECK (email IS NOT NULL OR phone IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS restock_once ON restock_requests
    (product_id, coalesce(email, ''), coalesce(phone, '')) WHERE notified_at IS NULL;
"""

_esquema_pronto = False
_esquema_trava = threading.Lock()


def _criar_esquema(conn):
    global _esquema_pronto
    if _esquema_pronto:
        return
    with _esquema_trava:
        if not _esquema_pronto:
            # Trava também no banco: durante um deploy, o serviço antigo e o
            # novo ficam no ar juntos por alguns instantes.
            conn.execute("SELECT pg_advisory_xact_lock(727001)")
            conn.execute(ESQUEMA)
            conn.commit()
            _esquema_pronto = True


@contextmanager
def banco():
    """Uma conexão por requisição, com commit no fim e rollback se der erro.

    Manter conexão aberta impediria o Neon de adormecer e gastaria a cota
    gratuita de processamento.
    """
    url = os.environ.get("DATABASE_URL", "").strip()
    if not url:
        raise Falha("Os pedidos ficam no painel da internet. "
                    "Este painel não está ligado ao banco de dados.", 503, codigo="sem_banco")
    try:
        import psycopg
        from psycopg.rows import dict_row
    except ImportError:
        raise Falha("Falta instalar o componente do banco de dados (psycopg).", 503,
                    codigo="sem_banco")
    try:
        # O endereço com -pooler não aceita comandos preparados.
        conn = psycopg.connect(url, row_factory=dict_row, prepare_threshold=None,
                               connect_timeout=15)
    except psycopg.Error as e:
        # Só o tipo do erro: a mensagem pode trazer o endereço do banco.
        print(f"[pedidos] banco inacessível: {type(e).__name__}", flush=True)
        raise Falha("Não conseguimos registrar agora. Tente de novo em instantes.", 503)
    try:
        with conn:
            _criar_esquema(conn)
            yield conn
    except psycopg.OperationalError as e:
        print(f"[pedidos] falha no banco: {type(e).__name__}", flush=True)
        raise Falha("Não conseguimos registrar agora. Tente de novo em instantes.", 503)


# ─── Limite de tentativas ─────────────────────────────────────────────────────
# Em memória, como o do login do painel: o serviço roda com um processo só.
_usos = {}
_usos_trava = threading.Lock()


def _ip():
    # Atrás do Render, remote_addr é o proxy, igual para todo mundo. Este
    # cabeçalho é escrito pela borda e não vale nada fora dela.
    if os.environ.get("REPO_DIR"):
        return request.headers.get("CF-Connecting-IP") or request.remote_addr or "?"
    return request.remote_addr or "?"


def _limitar(chave, maximo, segundos):
    agora = time.time()
    with _usos_trava:
        if len(_usos) > 5000:
            for k in [k for k, v in _usos.items() if not v or v[-1] < agora - 3600]:
                del _usos[k]
        fila = _usos.setdefault(chave, deque())
        while fila and fila[0] <= agora - segundos:
            fila.popleft()
        if len(fila) >= maximo:
            raise Falha("Muitas tentativas. Espere alguns minutos e tente de novo.", 429)
        fila.append(agora)


# ─── Leitura dos dados recebidos ──────────────────────────────────────────────
def _corpo():
    if (request.content_length or 0) > 64 * 1024:
        raise Falha("Pedido grande demais.", 413)
    dados = request.get_json(silent=True)
    if not isinstance(dados, dict):
        raise Falha("Dados inválidos.")
    return dados


def _texto(valor, maximo):
    if not isinstance(valor, str):
        return ""
    # O Postgres recusa o caractere nulo.
    return valor.replace("\x00", "").strip()[:maximo]


def _telefone(valor):
    """Só os dígitos, com DDD e sem o 55. Devolve '' se não parecer telefone."""
    d = re.sub(r"\D", "", valor if isinstance(valor, str) else "")
    if len(d) in (12, 13) and d.startswith("55"):
        d = d[2:]
    return d if len(d) in (10, 11) and d[0] != "0" else ""


def _nome(valor):
    nome = " ".join(_texto(valor, 80).split())
    if len(nome) < 2:
        raise Falha("Informe o seu nome.")
    return nome


def _contato(valor):
    """Separa o campo único de login em (email, telefone)."""
    valor = _texto(valor, 200)
    if "@" in valor:
        email = valor.lower()
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
            raise Falha("Confira o e-mail: ele parece incompleto.")
        return email, None
    tel = _telefone(valor)
    if not tel:
        raise Falha("Informe um e-mail ou um telefone com DDD.")
    return None, tel


def _centavos(preco):
    """'15', '38.00' e '1.234,50' viram centavos. Sem preço devolve None."""
    t = re.sub(r"[^\d.,]", "", str(preco or ""))
    if "," in t:
        t = t.replace(".", "").replace(",", ".")
    try:
        return round(float(t) * 100) if t else None
    except ValueError:
        return None


def _preco(p):
    """Centavos cobrados pela peça: o promocional, quando é menor que o normal."""
    cheio, promo = _centavos(p.get("price")), _centavos(p.get("promoPrice"))
    return promo if promo and cheio and promo < cheio else cheio


def _na_vitrine():
    """Peças que o cliente vê: sem as pausadas e sem as categorias escondidas."""
    catalogo = _ler_catalogo()
    escondidas = catalogo.get("hiddenCategories") or []
    return [p for p in catalogo["products"] if p.get("id") and not p.get("paused")
            and p.get("category") not in escondidas]


# ─── Senhas e sessões ─────────────────────────────────────────────────────────
# O Python do macOS vem sem scrypt.
_METODO = "scrypt" if hasattr(hashlib, "scrypt") else "pbkdf2:sha256"
# Conferida quando a conta não existe, para a resposta demorar o mesmo tempo.
_HASH_FALSO = generate_password_hash(secrets.token_hex(8), method=_METODO)


def _senha_nova(valor):
    if not isinstance(valor, str) or len(valor) < SENHA_MIN:
        raise Falha(f"A senha precisa ter pelo menos {SENHA_MIN} caracteres.")
    if len(valor) > 200:
        raise Falha("Essa senha é longa demais.")
    return generate_password_hash(valor, method=_METODO)


def _hash_token(token):
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _token_enviado():
    cab = request.headers.get("Authorization", "")
    return cab[7:].strip() if cab.startswith("Bearer ") else ""


def _abrir_sessao(conn, cliente_id):
    token = secrets.token_urlsafe(32)
    conn.execute("DELETE FROM sessions WHERE expires_at < now()")
    conn.execute(
        "INSERT INTO sessions (token_hash, customer_id, expires_at) "
        "VALUES (%s, %s, now() + make_interval(days => %s))",
        (_hash_token(token), cliente_id, SESSAO_DIAS))
    return token


def _cliente(conn, obrigatorio=True):
    token = _token_enviado()
    linha = conn.execute(
        "SELECT c.* FROM sessions s JOIN customers c ON c.id = s.customer_id "
        "WHERE s.token_hash = %s AND s.expires_at > now()", (_hash_token(token),)
    ).fetchone() if token else None
    if not linha and obrigatorio:
        raise Falha("Entre na sua conta para continuar.", 401, codigo="sessao")
    return linha


def _favoritos(conn, c):
    return [r["product_id"] for r in conn.execute(
        "SELECT product_id FROM favorites WHERE customer_id = %s "
        "ORDER BY created_at DESC, product_id", (c["id"],)).fetchall()]


def _entrou(conn, c):
    # Os favoritos vão junto para o site não precisar de outra ida ao banco.
    return jsonify({"ok": True, "token": _abrir_sessao(conn, c["id"]),
                    "customer": _cliente_json(c), "favorites": _favoritos(conn, c)})


def _cliente_json(c):
    return {"name": c["name"], "email": c["email"], "phone": c["phone"]}


# ─── Montagem do pedido para a tela ───────────────────────────────────────────
def _data(d):
    return d.astimezone(timezone.utc).isoformat()


def _resumo(o):
    return {
        "number": o["id"], "status": o["status"], "statusLabel": STATUS[o["status"]],
        "totalCents": o["total_cents"], "createdAt": _data(o["created_at"]),
        "token": o["public_token"],
    }


def _codigos():
    """Código de cada peça, lido do catálogo. Peça já excluída fica sem."""
    try:
        return {p.get("id"): p.get("code") or "" for p in _ler_catalogo()["products"]}
    except Exception as e:  # sem catálogo o pedido ainda precisa aparecer
        print(f"[pedidos] catálogo indisponível: {type(e).__name__}", flush=True)
        return {}


def _detalhe(conn, o):
    itens = conn.execute(
        "SELECT product_id, name, image, price_cents, quantity FROM order_items "
        "WHERE order_id = %s ORDER BY position", (o["id"],)).fetchall()
    codigos = _codigos()
    eventos = conn.execute(
        "SELECT status, created_at FROM order_events WHERE order_id = %s ORDER BY id",
        (o["id"],)).fetchall()
    return {
        **_resumo(o),
        "name": o["name"], "notes": o["notes"],
        "items": [{
            "productId": i["product_id"], "code": codigos.get(i["product_id"], ""),
            "name": i["name"], "image": i["image"],
            "priceCents": i["price_cents"], "quantity": i["quantity"],
        } for i in itens],
        "events": [{"status": e["status"], "statusLabel": STATUS[e["status"]],
                    "at": _data(e["created_at"])} for e in eventos],
    }


# ─── Rotas do site ────────────────────────────────────────────────────────────
@loja.after_request
def _cors(resp):
    origem = request.headers.get("Origin", "")
    resp.headers["Vary"] = "Origin"
    resp.headers["Cache-Control"] = "no-store"
    if origem in ORIGENS:
        resp.headers["Access-Control-Allow-Origin"] = origem
        resp.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
        resp.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
        resp.headers["Access-Control-Max-Age"] = "86400"
    return resp


@loja.route("/ping")
def ping():
    """Acorda o servidor quando alguém abre o site. Não toca no banco."""
    return jsonify({"ok": True})


def _ler_itens(recebidos):
    if not isinstance(recebidos, list) or not recebidos:
        raise Falha("Seu carrinho está vazio.")
    qtds = {}
    for it in recebidos:
        pid = it.get("id") if isinstance(it, dict) else None
        qtd = it.get("quantity") if isinstance(it, dict) else None
        if not isinstance(pid, str) or type(qtd) is not int or not 1 <= qtd <= MAX_QTD:
            raise Falha(f"Confira as quantidades: cada peça vai de 1 a {MAX_QTD}.")
        qtds[pid] = qtds.get(pid, 0) + qtd
    if len(qtds) > MAX_ITENS or max(qtds.values()) > MAX_QTD:
        raise Falha("Pedido grande demais. Fale com a loja pelo WhatsApp.")
    return qtds


@loja.route("/pedidos", methods=["POST"])
def criar_pedido():
    d = _corpo()
    nome = _nome(d.get("name"))
    tel = _telefone(d.get("phone"))
    if not tel:
        raise Falha("Informe um WhatsApp com DDD.")
    pedido_id = _texto(d.get("requestId"), 80)
    if len(pedido_id) < 16:
        raise Falha("Dados inválidos.")
    qtds = _ler_itens(d.get("items"))
    _limitar(("pedido", _ip()), 15, 600)
    _limitar(("pedido", "todos"), 200, 3600)

    with banco() as conn:
        # Repetição do mesmo envio (rede caiu, toque duplo): devolve o pedido
        # que já existe em vez de criar outro. Vem antes da conferência de
        # preço, senão uma mudança no meio faria o pedido parecer não feito.
        feito = conn.execute("SELECT * FROM orders WHERE request_id = %s", (pedido_id,)).fetchone()
        if feito:
            return jsonify({"ok": True, "order": _detalhe(conn, feito)})

        # O preço vale o do catálogo, nunca o que o navegador mandou.
        catalogo = {p["id"]: p for p in _na_vitrine() if not p.get("unavailable")}
        fora = [pid for pid in qtds if pid not in catalogo]
        precos = {pid: _preco(catalogo[pid]) for pid in qtds if pid in catalogo}
        estoques = {pid: catalogo[pid]["stock"] for pid in precos
                    if catalogo[pid].get("stock", MAX_QTD) < qtds[pid]}
        total = sum((precos[pid] or 0) * qtds[pid] for pid in precos)
        if fora or total != d.get("totalCents"):
            raise Falha("Alguns preços ou peças mudaram. Confira o carrinho e finalize de novo.",
                        409, codigo="mudou", precos=precos, indisponiveis=fora)

        if estoques:
            raise Falha("Não temos essa quantidade em estoque. Confira o carrinho e finalize de novo.",
                        409, codigo="mudou", precos=precos, indisponiveis=[], estoques=estoques)

        # Sessão vencida avisa, em vez de gravar em silêncio um pedido que não
        # apareceria no histórico da pessoa.
        cliente = _cliente(conn, obrigatorio=bool(_token_enviado()))
        o = conn.execute(
            "INSERT INTO orders (public_token, request_id, customer_id, name, phone, notes, total_cents) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s) ON CONFLICT (request_id) DO NOTHING RETURNING *",
            (secrets.token_urlsafe(18), pedido_id, cliente["id"] if cliente else None,
             nome, tel, _texto(d.get("notes"), 500), total)).fetchone()
        if not o:  # o outro envio terminou primeiro
            o = conn.execute("SELECT * FROM orders WHERE request_id = %s", (pedido_id,)).fetchone()
            return jsonify({"ok": True, "order": _detalhe(conn, o)})
        for pos, (pid, qtd) in enumerate(qtds.items()):
            p = catalogo[pid]
            conn.execute(
                "INSERT INTO order_items (order_id, position, product_id, name, image, price_cents, quantity) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s)",
                (o["id"], pos, pid, p.get("name") or "Peça",
                 "" if (p.get("image") or "").startswith("data:") else p.get("image") or "",
                 precos[pid], qtd))
        conn.execute("INSERT INTO order_events (order_id, status) VALUES (%s, %s)",
                     (o["id"], o["status"]))
        return jsonify({"ok": True, "order": _detalhe(conn, o)})


@loja.route("/pedidos/<token>")
def ver_pedido(token):
    """Acompanhamento pelo link privado: quem tem o link vê o pedido."""
    _limitar(("ver", _ip()), 120, 600)
    with banco() as conn:
        o = conn.execute("SELECT * FROM orders WHERE public_token = %s", (token,)).fetchone()
        if not o:
            raise Falha("Pedido não encontrado. Confira o link.", 404)
        return jsonify({"ok": True, "order": _detalhe(conn, o)})


@loja.route("/conta", methods=["POST"])
def criar_conta():
    d = _corpo()
    nome = _nome(d.get("name"))
    email, tel = _contato(d.get("login"))
    _limitar(("conta", _ip()), 10, 3600)
    senha = _senha_nova(d.get("password"))
    with banco() as conn:
        c = conn.execute(
            "INSERT INTO customers (name, email, phone, password_hash) VALUES (%s, %s, %s, %s) "
            "ON CONFLICT DO NOTHING RETURNING *", (nome, email, tel, senha)).fetchone()
        if not c:
            raise Falha("Já existe uma conta com esse "
                        + ("e-mail" if email else "telefone") + ". Tente entrar.", 409)
        return _entrou(conn, c)


@loja.route("/entrar", methods=["POST"])
def entrar():
    d = _corpo()
    email, tel = _contato(d.get("login"))
    senha = d.get("password")
    senha = senha[:200] if isinstance(senha, str) else ""
    _limitar(("entrar", _ip()), 20, 900)
    _limitar(("entrar", email or tel), 10, 900)
    with banco() as conn:
        c = conn.execute("SELECT * FROM customers WHERE email = %s OR phone = %s",
                         (email, tel)).fetchone()
        if not check_password_hash(c["password_hash"] if c else _HASH_FALSO, senha) or not c:
            raise Falha("E-mail, telefone ou senha incorretos.", 401)
        return _entrou(conn, c)


@loja.route("/sair", methods=["POST"])
def sair():
    with banco() as conn:
        conn.execute("DELETE FROM sessions WHERE token_hash = %s", (_hash_token(_token_enviado()),))
    return jsonify({"ok": True})


@loja.route("/senha", methods=["POST"])
def trocar_senha():
    d = _corpo()
    with banco() as conn:
        c = _cliente(conn)
        _limitar(("senha", c["id"]), 10, 900)
        atual = d.get("current")
        if not check_password_hash(c["password_hash"], atual[:200] if isinstance(atual, str) else ""):
            raise Falha("A senha atual não confere.")
        conn.execute("UPDATE customers SET password_hash = %s WHERE id = %s",
                     (_senha_nova(d.get("new")), c["id"]))
        # Derruba os outros aparelhos e mantém este.
        conn.execute("DELETE FROM sessions WHERE customer_id = %s AND token_hash <> %s",
                     (c["id"], _hash_token(_token_enviado())))
    return jsonify({"ok": True})


@loja.route("/meus-pedidos")
def meus_pedidos():
    with banco() as conn:
        c = _cliente(conn)
        linhas = conn.execute(
            "SELECT * FROM orders WHERE customer_id = %s ORDER BY id DESC LIMIT 200",
            (c["id"],)).fetchall()
        return jsonify({"ok": True, "customer": _cliente_json(c), "orders": [_resumo(o) for o in linhas],
                        "favorites": _favoritos(conn, c)})


@loja.route("/favoritos")
def ver_favoritos():
    with banco() as conn:
        return jsonify({"ok": True, "favorites": _favoritos(conn, _cliente(conn))})


@loja.route("/favoritos", methods=["POST"])
def marcar_favorito():
    """Recebe o estado desejado (on), então repetir o envio não desfaz nada."""
    d = _corpo()
    pid, marcar = d.get("id"), d.get("on")
    if not isinstance(pid, str) or not 0 < len(pid) <= 80 or "\x00" in pid or not isinstance(marcar, bool):
        raise Falha("Dados inválidos.")
    _limitar(("favorito", _ip()), 200, 600)
    if marcar and not any(p.get("id") == pid for p in _ler_catalogo()["products"]):
        raise Falha("Essa peça saiu do catálogo.", 404)
    with banco() as conn:
        c = _cliente(conn)
        if marcar:
            if len(_favoritos(conn, c)) >= MAX_FAVORITOS:
                raise Falha("Sua lista de favoritos está cheia. Remova alguma peça primeiro.")
            conn.execute("INSERT INTO favorites (customer_id, product_id) VALUES (%s, %s) "
                         "ON CONFLICT DO NOTHING", (c["id"], pid))
        else:
            conn.execute("DELETE FROM favorites WHERE customer_id = %s AND product_id = %s",
                         (c["id"], pid))
        return jsonify({"ok": True})


@loja.route("/avisos", methods=["POST"])
def pedir_aviso():
    """Me avise quando voltar: com conta usa os dados dela; sem conta, pede."""
    d = _corpo()
    com_conta = bool(_token_enviado())
    nome = email = tel = None
    if not com_conta:
        nome = _nome(d.get("name"))
        email, tel = _contato(d.get("contact"))
    _limitar(("aviso", _ip()), 20, 600)
    _limitar(("aviso", "todos"), 300, 3600)
    peca = next((p for p in _na_vitrine() if p["id"] == d.get("id")), None)
    if not peca:
        raise Falha("Essa peça saiu do catálogo.", 404)
    if not peca.get("unavailable"):
        raise Falha("Boa notícia: essa peça já voltou! Atualize a página para comprar.", 409, codigo="voltou")
    with banco() as conn:
        c = _cliente(conn) if com_conta else None
        if c:
            nome, email, tel = c["name"], c["email"], c["phone"]
        # Quem já está na lista recebe a mesma resposta.
        conn.execute(
            "INSERT INTO restock_requests (product_id, product_name, customer_id, name, email, phone) "
            "VALUES (%s, %s, %s, %s, %s, %s) ON CONFLICT DO NOTHING",
            (peca["id"], peca.get("name") or "Peça", c["id"] if c else None, nome, email, tel))
        return jsonify({"ok": True})


# ─── Rotas do operador (atrás da senha do painel) ─────────────────────────────
def _do_operador(conn, o):
    conta = conn.execute("SELECT * FROM customers WHERE id = %s", (o["customer_id"],)).fetchone() \
        if o["customer_id"] else None
    return {**_detalhe(conn, o), "phone": o["phone"],
            "account": _cliente_json(conta) if conta else None}


@operador.route("/orders")
def listar_pedidos():
    status = request.args.get("status", "")
    busca = _texto(request.args.get("q"), 80)
    antes = request.args.get("before", type=int)
    onde, valores = [], []
    if busca:
        digitos = re.sub(r"\D", "", busca)
        # strpos em vez de LIKE: % e _ digitados na busca não viram curinga.
        cond = ["strpos(lower(o.name), lower(%s)) > 0"]
        valores.append(busca)
        if digitos:
            cond += ["o.id::text = %s", "strpos(o.phone, %s) > 0"]
            valores += [digitos, digitos]
        onde.append("(" + " OR ".join(cond) + ")")
    with banco() as conn:
        filtro = " WHERE " + " AND ".join(onde) if onde else ""
        contagem = {s: 0 for s in STATUS}
        for r in conn.execute(f"SELECT status, count(*) AS n FROM orders o{filtro} GROUP BY status",
                              valores).fetchall():
            contagem[r["status"]] = r["n"]
        if status in STATUS:
            onde.append("o.status = %s")
            valores.append(status)
        if antes:
            onde.append("o.id < %s")
            valores.append(antes)
        filtro = " WHERE " + " AND ".join(onde) if onde else ""
        linhas = conn.execute(
            "SELECT o.*, (SELECT sum(quantity) FROM order_items i WHERE i.order_id = o.id) AS pecas "
            f"FROM orders o{filtro} ORDER BY o.id DESC LIMIT %s", (*valores, POR_PAGINA + 1)).fetchall()
    return jsonify({
        "ok": True, "statuses": list(STATUS.items()), "counts": contagem, "more": len(linhas) > POR_PAGINA,
        "orders": [{**_resumo(o), "name": o["name"], "phone": o["phone"], "pieces": int(o["pecas"] or 0)}
                   for o in linhas[:POR_PAGINA]],
    })


@operador.route("/orders/<int:numero>")
def abrir_pedido(numero):
    with banco() as conn:
        o = conn.execute("SELECT * FROM orders WHERE id = %s", (numero,)).fetchone()
        if not o:
            raise Falha("Pedido não encontrado.", 404)
        return jsonify({"ok": True, "order": _do_operador(conn, o)})


# Pedido aceito tira do estoque; cancelado, ou de volta ao começo, devolve.
# Pedido que só chegou não mexe: muita gente pede e não fecha no WhatsApp.
ACEITOS = ("producao", "entrega", "entregue")


def _mover_estoque(conn, numero, aceito):
    """Devolve o aviso para mostrar a quem mudou o status, se houver."""
    itens = conn.execute("SELECT * FROM order_items WHERE order_id = %s ORDER BY position",
                         (numero,)).fetchall()
    if aceito:
        querido = {i["product_id"]: -i["quantity"] for i in itens if not i["stock_taken"]}
    else:
        querido = {i["product_id"]: i["stock_taken"] for i in itens if i["stock_taken"]}
        conn.execute("UPDATE order_items SET stock_taken = 0 WHERE order_id = %s", (numero,))
    if not querido:
        return None
    controladas = {p["id"] for p in _ler_catalogo()["products"] if "stock" in p}
    feito, aviso = _ajustar_estoque(querido, f"Estoque do pedido {numero}")
    if not aceito:
        return aviso
    for pid, mudou in feito.items():
        conn.execute("UPDATE order_items SET stock_taken = %s WHERE order_id = %s AND product_id = %s",
                     (-mudou, numero, pid))
    faltou = [f"{i['name']} (faltam {i['quantity'] + feito.get(i['product_id'], 0)})" for i in itens
              if i["product_id"] in querido and i["product_id"] in controladas
              and i["quantity"] + feito.get(i["product_id"], 0) > 0]
    return "Atenção, estoque insuficiente: " + ", ".join(faltou) if faltou else aviso


@operador.route("/orders/<int:numero>/status", methods=["PUT"])
def mudar_status(numero):
    novo = _corpo().get("status")
    if not isinstance(novo, str) or novo not in STATUS:
        raise Falha("Status inválido.")
    with banco() as conn:
        o = conn.execute("SELECT * FROM orders WHERE id = %s FOR UPDATE", (numero,)).fetchone()
        if not o:
            raise Falha("Pedido não encontrado.", 404)
        aviso, antes = None, o["status"]
        if antes != novo:
            o = conn.execute("UPDATE orders SET status = %s WHERE id = %s RETURNING *",
                             (novo, numero)).fetchone()
            conn.execute("INSERT INTO order_events (order_id, status) VALUES (%s, %s)", (numero, novo))
            # Por último: se algo acima falhar, o estoque não foi mexido.
            if (antes in ACEITOS) != (novo in ACEITOS):
                aviso = _mover_estoque(conn, numero, novo in ACEITOS)
        return jsonify({"ok": True, "order": _do_operador(conn, o), "aviso": aviso})


def _celula(valor):
    # Texto digitado por visitante que comece assim viraria fórmula no Excel.
    t = str(valor if valor is not None else "")
    return "'" + t if t[:1] in ("=", "+", "-", "@", "\t", "\r") else t


@operador.route("/orders/export.csv")
def exportar():
    """Cópia de segurança: uma linha por peça de cada pedido."""
    with banco() as conn:
        linhas = conn.execute(
            "SELECT o.*, i.name AS peca, i.product_id, i.quantity, i.price_cents FROM orders o "
            "JOIN order_items i ON i.order_id = o.id ORDER BY o.id, i.position").fetchall()
    codigos = _codigos()
    reais = lambda c: "" if c is None else f"{c / 100:.2f}".replace(".", ",")
    saida = io.StringIO()
    w = csv.writer(saida, delimiter=";")
    w.writerow(["Pedido", "Data (UTC)", "Status", "Cliente", "WhatsApp", "Observações",
                "Código", "Peça", "Quantidade", "Preço unitário", "Total do pedido"])
    for r in linhas:
        w.writerow([_celula(v) for v in (
            r["id"], r["created_at"].astimezone(timezone.utc).strftime("%d/%m/%Y %H:%M"),
            STATUS[r["status"]], r["name"], r["phone"], r["notes"], codigos.get(r["product_id"], ""), r["peca"], r["quantity"],
            reais(r["price_cents"]), reais(r["total_cents"]))])
    nome = f"pedidos-{datetime.now(timezone.utc):%Y-%m-%d}.csv"
    # O BOM faz o Excel reconhecer os acentos.
    return Response("\ufeff" + saida.getvalue(), mimetype="text/csv",
                    headers={"Content-Disposition": f'attachment; filename="{nome}"',
                             "Cache-Control": "no-store"})


@operador.route("/restock")
def lista_de_espera():
    """Quem pediu aviso e ainda não foi avisado, da espera mais antiga à mais nova."""
    with banco() as conn:
        linhas = conn.execute("SELECT * FROM restock_requests WHERE notified_at IS NULL "
                              "ORDER BY id LIMIT 2000").fetchall()
    return jsonify({"ok": True, "requests": [{
        "id": r["id"], "productId": r["product_id"], "productName": r["product_name"],
        "name": r["name"], "email": r["email"], "phone": r["phone"],
        "account": r["customer_id"] is not None, "createdAt": _data(r["created_at"]),
    } for r in linhas]})


@operador.route("/restock/<int:numero>", methods=["PUT"])
def marcar_avisado(numero):
    avisado = _corpo().get("notified")
    if not isinstance(avisado, bool):
        raise Falha("Dados inválidos.")
    with banco() as conn:
        # Desfazer não pode criar repetido, se a pessoa pediu de novo no meio.
        r = conn.execute(
            "UPDATE restock_requests r SET notified_at = CASE WHEN %s THEN now() END WHERE id = %s "
            "AND (%s OR NOT EXISTS (SELECT 1 FROM restock_requests x WHERE x.notified_at IS NULL "
            "AND x.id <> r.id AND x.product_id = r.product_id AND x.email IS NOT DISTINCT FROM r.email "
            "AND x.phone IS NOT DISTINCT FROM r.phone)) RETURNING id",
            (avisado, numero, avisado)).fetchone()
        if not r:
            raise Falha("Não encontramos esse pedido de aviso. Atualize a lista.", 404)
    return jsonify({"ok": True})


@operador.route("/customers/reset", methods=["POST"])
def redefinir_senha():
    """Gera uma senha provisória para quem esqueceu a dela."""
    email, tel = _contato(_corpo().get("login"))
    # Sem caracteres que se confundem ao ditar ou copiar à mão.
    provisoria = "".join(secrets.choice("abcdefghjkmnpqrstuvwxyz23456789") for _ in range(10))
    with banco() as conn:
        c = conn.execute(
            "UPDATE customers SET password_hash = %s WHERE email = %s OR phone = %s RETURNING *",
            (_senha_nova(provisoria), email, tel)).fetchone()
        if not c:
            raise Falha("Nenhuma conta com esse e-mail ou telefone.", 404)
        conn.execute("DELETE FROM sessions WHERE customer_id = %s", (c["id"],))
    return jsonify({"ok": True, "password": provisoria, "customer": _cliente_json(c)})
