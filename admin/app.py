import os
import io
import re
import json
import hmac
import time
import uuid
import base64
import secrets
import mimetypes
import subprocess
import threading
import urllib.request
import urllib.error
from urllib.parse import quote
from datetime import timedelta
from pathlib import Path
from flask import (
    Flask, request, jsonify, send_from_directory, render_template,
    session, redirect, url_for,
)

import pedidos

try:
    from PIL import Image, ImageOps
except ImportError:  # pacote de desktop: sem miniatura, a tela usa a foto inteira
    Image = None

BASE_DIR = Path(__file__).parent

# Hospedado, o painel trabalha num clone do repositório feito no boot, porque o
# disco desses serviços é efêmero e o GitHub é o armazenamento de verdade.
# Sem REPO_DIR, o comportamento é o de sempre: a pasta do próprio projeto.
_repo_dir = os.environ.get("REPO_DIR", "").strip()
REPO_ROOT = Path(_repo_dir).expanduser() if _repo_dir else BASE_DIR.parent

# A pasta do site chama-se "docs" porque o GitHub Pages só serve a raiz
# do repositório ou /docs quando publica a partir de uma branch.
SITE_DIR = REPO_ROOT / "docs"
PRODUCTS_JSON = SITE_DIR / "products.json"
IMAGES_DIR = SITE_DIR / "images"
MINI_DIR = SITE_DIR / "mini"
LADO_MINI = 480

# Hospedado, as fotos saem do site (GitHub), e não daqui: o plano gratuito do
# Render dá 5 GB de tráfego por mês, e a lista de peças gastava 130 MB por vez.
SITE_URL = os.environ.get(
    "SITE_URL", "https://divinalollaacessorios.com.br" if _repo_dir else ""
).strip().rstrip("/")
CONFIG_JSON = BASE_DIR / "config.json"
# Credencial de publicação. No pacote de desktop ela viaja em chave/publicar;
# hospedado, o entrypoint grava num caminho fora do repositório e aponta
# PUBLISH_KEY_PATH para lá. Vale só para este repositório e nunca é versionada.
_key_path = os.environ.get("PUBLISH_KEY_PATH", "").strip()
PUBLISH_KEY = Path(_key_path).expanduser() if _key_path else BASE_DIR.parent / "chave" / "publicar"
ALLOWED_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".gif"}
MAX_FOTOS = 5  # por peça; a tela do painel usa o mesmo número

# ─── Config (admin-only settings; NÃO publicado no site público) ──────────────
DEFAULT_CONFIG = {
    "server": {
        "host": "127.0.0.1",     # use 0.0.0.0 para acessar de outros dispositivos
        "port": 5001,          # 5000 é usada pelo AirPlay Receiver no macOS
        "publicUrl": "",         # URL pública do admin quando hospedado num servidor
        "apiToken": "",          # token exigido de quem conectar neste catálogo remotamente
    },
    "dataSource": {
        "mode": "local",         # "local" (arquivo) ou "remote" (servidor)
        "localPath": "",         # caminho do products.json (vazio = padrão do projeto)
        "remoteUrl": "",         # URL do /api/catalog do servidor remoto
        "remoteToken": "",       # token para autenticar no catálogo remoto
    },
}

DEFAULT_CATALOG = {
    # storyPhoto: a foto da seção "Nossa história" do site. Vazio = o site usa
    # a imagem que está fixa no HTML.
    "store": {"name": "Divina Lolla", "description": "Catálogo de produtos", "logo": "", "storyPhoto": ""},
    "contact": {
        "whatsapp": "",
        "interestTemplate": "Olá! Tenho interesse no produto:\n*{nome}*{preco}\nEle ainda está disponível?",
    },
    "categories": [],         # a ordem da lista é a prioridade no site
    "pinnedCategories": [],   # fixadas: aparecem antes das demais
    "hiddenCategories": [],   # escondidas do site, com tudo o que têm dentro
    "subcategories": {},      # categoria -> nomes, na ordem dos botões do site
    "categoryIcons": {},      # desenho escolhido; sem ele, o site sugere pelo nome
    "products": [],
}

app = Flask(__name__)
# Fotos de celular passam de 3MB cada, e agora várias sobem de uma vez. O
# werkzeug grava o excedente em disco, então o número alto não consome memória.
app.config["MAX_CONTENT_LENGTH"] = 64 * 1024 * 1024  # 64MB


@app.errorhandler(413)
def _arquivo_grande(_e):
    return jsonify({
        "ok": False,
        "error": "As fotos somam mais do que o envio aceita (64 MB). "
                 "Envie em duas vezes, ou use fotos menores.",
    }), 413


# ─── Senha do painel ──────────────────────────────────────────────────────────
# A senha só existe quando ADMIN_PASSWORD está no ambiente. Sem ela, o painel
# roda como sempre rodou — o que é seguro porque escuta em 127.0.0.1, alcançável
# apenas pela própria máquina. Hospedado, sem senha, seria um formulário público
# de edição do site: por isso as duas travas mais abaixo se recusam a subir.
ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD", "")
AUTH_ENABLED = bool(ADMIN_PASSWORD)

# Hospedado, cada alteração já vai para o site. O disco desses serviços é
# efêmero: o que ficasse esperando o botão Publicar sumiria no próximo
# reinício, sem aviso. No pacote de desktop nada muda — lá o arquivo fica no
# computador e publicar continua sendo uma decisão de quem cadastra.
AUTO_PUBLISH = os.environ.get(
    "AUTO_PUBLISH", "1" if _repo_dir else "0"
).strip() not in ("", "0")

# Chave de sessão fixa entre reinícios quando informada; sem ela, todo restart
# desloga quem estava dentro.
app.secret_key = os.environ.get("SECRET_KEY") or secrets.token_hex(32)
app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    # Atrás de HTTPS o cookie não deve trafegar em claro. Localmente não há
    # HTTPS, e exigir isso impediria o login.
    SESSION_COOKIE_SECURE=os.environ.get("FORCE_HTTPS", "").strip() not in ("", "0"),
    PERMANENT_SESSION_LIFETIME=timedelta(days=7),
)

# Hospedado é justamente onde a senha não pode faltar.
if _repo_dir and not AUTH_ENABLED:
    raise RuntimeError(
        "REPO_DIR indica painel hospedado, mas ADMIN_PASSWORD não foi definida. "
        "Sem senha o painel ficaria aberto na internet: qualquer pessoa com o "
        "endereço poderia apagar o catálogo e publicar no site."
    )

# Rotas que a sessão não guarda: a própria tela de login, os arquivos estáticos
# e a API de catálogo, que tem o seu próprio token.
OPEN_ENDPOINTS = {"login", "logout", "static", "catalog_get", "catalog_put"}

MAX_TENTATIVAS = 5
BLOQUEIO_SEGUNDOS = 60
_tentativas = {}  # ip -> [falhas, momento da última]


def _senha_confere(digitada):
    # Em bytes: com texto, compare_digest dá erro se houver acento na senha.
    return hmac.compare_digest(digitada.encode("utf-8"), ADMIN_PASSWORD.encode("utf-8"))


def _bloqueio_restante(ip):
    falhas, quando = _tentativas.get(ip, (0, 0.0))
    if falhas < MAX_TENTATIVAS:
        return 0
    faltam = int(BLOQUEIO_SEGUNDOS - (time.time() - quando))
    if faltam <= 0:
        _tentativas.pop(ip, None)
        return 0
    return faltam


def _registrar_falha(ip):
    falhas, _ = _tentativas.get(ip, (0, 0.0))
    _tentativas[ip] = (falhas + 1, time.time())


def logado():
    return bool(session.get("auth"))


@app.before_request
def _exigir_login():
    # As rotas do blueprint "loja" são as que o site público chama; as do
    # operador ("operador") continuam atrás da senha.
    if (not AUTH_ENABLED or logado() or request.endpoint in OPEN_ENDPOINTS
            or request.blueprint == "loja"):
        return None
    # Chamada de tela devolve JSON; navegação vai para o login.
    if request.path.startswith("/api/"):
        return jsonify({"error": "Sessão expirada. Entre de novo para continuar."}), 401
    # full_path deixa um "?" solto quando não há query; ele iria para a barra
    # de endereços depois do login.
    return redirect(url_for("login", next=request.full_path.rstrip("?")))


@app.route("/login", methods=["GET", "POST"])
def login():
    if not AUTH_ENABLED:
        return redirect("/")

    erro = None
    ip = request.remote_addr or "?"

    if request.method == "POST":
        faltam = _bloqueio_restante(ip)
        if faltam:
            erro = f"Muitas tentativas erradas. Espere {faltam} segundos."
        elif _senha_confere(request.form.get("password", "")):
            session.clear()
            session["auth"] = True
            session.permanent = True
            _tentativas.pop(ip, None)
            destino = request.args.get("next") or "/"
            # Só caminho interno: "//outro.site" seria um redirecionamento externo.
            if not destino.startswith("/") or destino.startswith("//"):
                destino = "/"
            return redirect(destino)
        else:
            _registrar_falha(ip)
            erro = "Senha incorreta."

    return render_template("login.html", erro=erro), (401 if erro else 200)


@app.route("/logout")
def logout():
    session.clear()
    return redirect(url_for("login") if AUTH_ENABLED else "/")


# ─── Config helpers ───────────────────────────────────────────────────────────
def _deep_merge(base, override):
    out = dict(base)
    for k, v in (override or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge(out[k], v)
        else:
            out[k] = v
    return out


def load_config():
    cfg = json.loads(json.dumps(DEFAULT_CONFIG))  # deep copy
    if CONFIG_JSON.exists():
        try:
            with open(CONFIG_JSON, "r", encoding="utf-8") as f:
                cfg = _deep_merge(cfg, json.load(f))
        except (json.JSONDecodeError, OSError):
            pass
    return cfg


def save_config(cfg):
    with open(CONFIG_JSON, "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)


# ─── Armazenamento do catálogo (respeita a fonte de dados configurada) ────────
def _local_path():
    cfg = load_config()
    custom = (cfg["dataSource"].get("localPath") or "").strip()
    return Path(custom).expanduser() if custom else PRODUCTS_JSON


def _normalize_product(p):
    """Acerta as fotos de um produto.

    Cada peça pode ter várias fotos em "images". Catálogos gravados antes disso
    trazem só "image", então ela vira a primeira da lista. E "image" continua
    existindo, sempre apontando para a foto de capa: é o que os cartões do site
    leem, e o que mantém catálogos antigos funcionando sem conversão.
    """
    fotos = p.get("images")
    fotos = [f for f in fotos if f] if isinstance(fotos, list) else []
    if not fotos and p.get("image"):
        fotos = [p["image"]]
    p["images"] = fotos
    p["image"] = fotos[0] if fotos else ""
    # Os campos abaixo só existem quando valem, para não poluir o catálogo.
    ajustes = p.pop("photoAdjust", None)
    ajustes = {f: ajustes[f] for f in fotos if _ajuste_valido(ajustes.get(f))} \
        if isinstance(ajustes, dict) else {}
    if ajustes:
        p["photoAdjust"] = ajustes
    if not p.get("category") or not p.get("subcategory"):
        p.pop("subcategory", None)
    if type(p.get("stock")) is not int or p["stock"] < 0:
        p.pop("stock", None)
    elif p["stock"] == 0 and not p.get("paused"):
        p["unavailable"] = True   # acabou: o site passa a oferecer o aviso
    return p


def _ajuste_valido(a):
    """Enquadramento da foto: [zoom, deslocamento x, deslocamento y].

    1 mostra a foto inteira no quadro; os deslocamentos são frações dele. Pode
    vir ainda a cor do fundo da foto (#rrggbb).
    Quem desenha é docs/enquadre.js.
    """
    return (isinstance(a, list) and len(a) in (3, 4)
            and all(type(n) in (int, float) for n in a[:3])
            and (len(a) == 3 or (isinstance(a[3], str) and re.fullmatch(r"#[0-9a-f]{6}", a[3]) is not None))
            and 1 <= a[0] <= 6 and abs(a[1]) <= 4 and abs(a[2]) <= 4)


def _dar_codigos(data):
    """Toda peça tem um código curto e único (DL001), que não muda mais.

    "nextCode" só cresce: sem ele, excluir a última peça faria o código dela
    voltar em outra, e um pedido antigo apontaria para a peça errada. Código
    repetido (duas máquinas cadastrando ao mesmo tempo) fica com a primeira.
    """
    def numero(p):
        m = re.fullmatch(r"DL(\d{3,9})", str(p.get("code") or ""))
        return int(m[1]) if m else 0

    guardado = data.get("nextCode")
    proximo = max([guardado if type(guardado) is int else 1, 1]
                  + [numero(p) + 1 for p in data["products"]])
    vistos = set()
    for p in data["products"]:
        if not numero(p) or p["code"] in vistos:
            p["code"] = f"DL{proximo:03d}"
            proximo += 1
        vistos.add(p["code"])
    data["nextCode"] = proximo


def _normalize(data):
    """Garante que store/contact/categories/products existam com defaults."""
    data = data or {}
    data["store"] = _deep_merge(DEFAULT_CATALOG["store"], data.get("store"))
    data["contact"] = _deep_merge(DEFAULT_CATALOG["contact"], data.get("contact"))
    data["products"] = [_normalize_product(p) for p in (data.get("products") or [])]
    _dar_codigos(data)
    # Toda categoria em uso precisa estar na lista, senão a peça fica fora do
    # filtro do site. As que faltam entram no fim, sem mexer na ordem escolhida.
    usadas = [p["category"] for p in data["products"] if p.get("category")]
    data["categories"] = list(dict.fromkeys((data.get("categories") or []) + usadas))
    fixadas = data.get("pinnedCategories") or []
    data["pinnedCategories"] = [c for c in data["categories"] if c in fixadas]
    escondidas = data.get("hiddenCategories") or []
    data["hiddenCategories"] = [c for c in data["categories"] if c in escondidas]
    subs = data.get("subcategories") or {}
    data["subcategories"] = {}
    for c in data["categories"]:
        em_uso = [p["subcategory"] for p in data["products"]
                  if p.get("category") == c and p.get("subcategory")]
        nomes = list(dict.fromkeys((subs.get(c) or []) + em_uso))
        if nomes:
            data["subcategories"][c] = nomes
    icones = data.get("categoryIcons") or {}
    data["categoryIcons"] = {c: icones[c] for c in data["categories"] if icones.get(c)}
    return data


def load_local():
    path = _local_path()
    if not path.exists():
        return json.loads(json.dumps(DEFAULT_CATALOG))
    with open(path, "r", encoding="utf-8") as f:
        return _normalize(json.load(f))


def save_local(data):
    path = _local_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(_normalize(data), f, ensure_ascii=False, indent=2)


def _remote_request(url, token, method="GET", payload=None):
    headers = {"Accept": "application/json"}
    if token:
        headers["X-Api-Token"] = token
    body = None
    if payload is not None:
        body = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=15) as resp:
        raw = resp.read().decode("utf-8")
        return json.loads(raw) if raw else {}


def load_data():
    cfg = load_config()
    if cfg["dataSource"]["mode"] == "remote":
        url = cfg["dataSource"].get("remoteUrl", "").strip()
        if not url:
            raise RuntimeError("Fonte de dados remota sem URL configurada.")
        return _normalize(_remote_request(url, cfg["dataSource"].get("remoteToken", "")))
    return load_local()


def save_data(data):
    cfg = load_config()
    if cfg["dataSource"]["mode"] == "remote":
        url = cfg["dataSource"].get("remoteUrl", "").strip()
        if not url:
            raise RuntimeError("Fonte de dados remota sem URL configurada.")
        _remote_request(url, cfg["dataSource"].get("remoteToken", ""), method="PUT", payload=_normalize(data))
        return
    save_local(data)


def is_remote():
    return load_config()["dataSource"]["mode"] == "remote"


def _git_env(extra=None):
    """Ambiente dos comandos git, já com a credencial de publicação do pacote.

    Quando a chave vem junto, o git usa só ela — nem agente SSH, nem chave
    pessoal. É o que permite o painel publicar numa máquina onde ninguém
    configurou GitHub à mão.
    """
    env = dict(os.environ)
    if PUBLISH_KEY.exists():
        # Descompactar o pacote costuma deixar a permissão aberta, e aí o ssh
        # recusa a chave.
        try:
            os.chmod(PUBLISH_KEY, 0o600)
        except OSError:
            pass
        env["GIT_SSH_COMMAND"] = (
            f'ssh -i "{PUBLISH_KEY}" -o IdentitiesOnly=yes -o IdentityAgent=none'
            f" -o StrictHostKeyChecking=accept-new"
        )
    env.update(extra or {})
    return env


def _git(repo_dir, *args, env=None):
    return subprocess.run(
        ["git", *args], cwd=repo_dir, capture_output=True, text=True, env=_git_env(env)
    )


# Fotos enviadas por este processo: nome -> quando chegaram ao GitHub (None =
# ainda não chegaram). O site leva cerca de um minuto para publicá-las.
_fotos_novas = {}
ESPERA_SITE = 600


def _criar_mini(nome):
    """Versão leve de docs/images/<nome>, para as listas do painel."""
    if Image is None:
        return
    destino = MINI_DIR / f"{nome}.jpg"
    try:
        with Image.open(IMAGES_DIR / nome) as img:
            img.draft("RGB", (LADO_MINI, LADO_MINI))
            img = ImageOps.exif_transpose(img)
            img.thumbnail((LADO_MINI, LADO_MINI))
            img = img.convert("RGBA")
            fundo = Image.new("RGB", img.size, "white")  # JPG não tem transparência
            fundo.paste(img, mask=img.getchannel("A"))
            MINI_DIR.mkdir(parents=True, exist_ok=True)
            fundo.save(destino, "JPEG", quality=72, optimize=True)
    except Exception as e:  # sem miniatura a peça continua valendo
        destino.unlink(missing_ok=True)
        app.logger.warning("Sem miniatura para %s: %s", nome, e)


def _store_image(product_id, file):
    """Salva a imagem. Local: arquivo em docs/images. Remoto: data URI embutido."""
    ext = Path(file.filename).suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        return None
    if is_remote():
        mime = mimetypes.types_map.get(ext, "image/jpeg")
        b64 = base64.b64encode(file.read()).decode("ascii")
        return f"data:{mime};base64,{b64}"
    IMAGES_DIR.mkdir(parents=True, exist_ok=True)
    filename = f"{product_id}{ext}"
    file.save(IMAGES_DIR / filename)
    _fotos_novas[filename] = None
    _criar_mini(filename)
    return f"images/{filename}"


def _store_images(product_id, files):
    """Grava várias fotos de uma vez e devolve as que deram certo.

    Cada arquivo ganha um sufixo próprio: sem ele, a segunda foto sobrescreveria
    a primeira, já que o nome vinha só do id do produto.
    """
    refs = []
    for f in files:
        if not f or not f.filename:
            continue
        ref = _store_image(f"{product_id}-{uuid.uuid4().hex[:8]}", f)
        if ref:
            refs.append(ref)
    return refs


def _arquivos_enviados():
    """Fotos do formulário, aceitando o campo antigo de foto única."""
    arquivos = request.files.getlist("images") + request.files.getlist("image")
    return [f for f in arquivos if f and f.filename]


def _problema_nas_fotos(arquivos, mantidas=0, limite=MAX_FOTOS):
    """Confere antes de gravar: recusar depois deixaria arquivo solto no disco."""
    for f in arquivos:
        if Path(f.filename).suffix.lower() not in ALLOWED_EXTENSIONS:
            return f"A foto {f.filename} está num formato que o site não abre. Use JPG, PNG ou WEBP."
    if mantidas + len(arquivos) > limite:
        return f"Cada peça pode ter até {MAX_FOTOS} fotos."
    return None


def _remove_image(image_ref):
    if not image_ref or image_ref.startswith("data:"):
        return
    old = SITE_DIR / image_ref
    if old.exists():
        old.unlink()
    (MINI_DIR / f"{old.name}.jpg").unlink(missing_ok=True)


# ─── Páginas ──────────────────────────────────────────────────────────────────
@app.route("/")
def index():
    # O botão de sair só faz sentido quando há uma sessão para encerrar.
    return render_template("index.html", auth=AUTH_ENABLED)


# ─── Dados do catálogo (usados pelo admin) ────────────────────────────────────
@app.route("/api/data")
def get_data():
    try:
        return jsonify(load_data())
    except Exception as e:
        return jsonify({"error": str(e)}), 502


@app.route("/api/store", methods=["PUT"])
def update_store():
    data = load_data()
    body = request.json or {}
    if "name" in body:
        data["store"]["name"] = body["name"]
    if "description" in body:
        data["store"]["description"] = body["description"]
    if "logo" in body:
        data["store"]["logo"] = body["logo"]
    if "storyPhoto" in body:
        data["store"]["storyPhoto"] = body["storyPhoto"]
    if "whatsapp" in body:
        data["contact"]["whatsapp"] = body["whatsapp"]
    if "interestTemplate" in body:
        data["contact"]["interestTemplate"] = body["interestTemplate"]
    if "categories" in body:
        data["categories"] = body["categories"]
    if "products" in body:
        data["products"] = body["products"]
    save_data(data)
    aviso = _auto_publicar("Atualizar dados da loja")
    return jsonify({"ok": True, "aviso": aviso})


@app.route("/api/store/photo", methods=["POST"])
def update_story_photo():
    """Troca a foto da seção 'Nossa história' do site."""
    file = request.files.get("photo")
    if not file or not file.filename:
        return jsonify({"ok": False, "error": "Escolha uma imagem."}), 400

    # Nome novo a cada envio: reaproveitar o mesmo arquivo faria o navegador
    # continuar mostrando a foto antiga, que já está no cache dele.
    ref = _store_image(f"historia-{uuid.uuid4().hex[:8]}", file)
    if not ref:
        return jsonify({
            "ok": False,
            "error": "Formato não aceito. Use JPG, PNG, WEBP ou GIF.",
        }), 400

    data = load_data()
    anterior = data["store"].get("storyPhoto", "")
    if anterior and anterior != ref:
        _remove_image(anterior)
    data["store"]["storyPhoto"] = ref
    save_data(data)

    aviso = _auto_publicar("Trocar a foto da nossa história")
    return jsonify({"ok": True, "photo": ref, "aviso": aviso})


# venda: normal. falta: aparece com "me avise quando voltar". pausada: some do
# site, sem perder o cadastro.
SITUACOES = ("venda", "falta", "pausada")


def _definir_situacao(product, situacao):
    for campo, vale in (("unavailable", situacao == "falta"), ("paused", situacao == "pausada")):
        if vale:
            product[campo] = True
        else:
            product.pop(campo, None)


def _aplicar_campos(data, product, form):
    """Passa o formulário para a peça. Devolve a mensagem de erro, se houver."""
    for campo in ("name", "description", "price", "category"):
        product[campo] = form.get(campo, product.get(campo) or "").strip()

    if "promoPrice" in form:
        promo = form["promoPrice"].strip()
        product.pop("promoPrice", None)
        if promo:
            product["promoPrice"] = promo
            valor, cheio = pedidos._centavos(promo), pedidos._centavos(product["price"])
            if not valor or not cheio or valor >= cheio:
                return "O preço promocional precisa ser menor que o preço normal."

    if "stock" in form:
        estoque = form["stock"].strip()
        product.pop("stock", None)
        if estoque:
            if not re.fullmatch(r"[0-9]{1,4}", estoque):
                return "A quantidade em estoque precisa ser um número de 0 a 9999."
            product["stock"] = int(estoque)

    if "status" in form:
        if form["status"] not in SITUACOES:
            return "Situação inválida."
        _definir_situacao(product, form["status"])
    elif "unavailable" in form:
        _definir_situacao(product, "falta" if form["unavailable"] == "1" else "venda")

    existentes = data["subcategories"].get(product["category"], [])
    if "subcategory" in form:
        nome = _nome_categoria(form["subcategory"])[:60]
        product["subcategory"] = next(
            (s for s in existentes if s.casefold() == nome.casefold()), nome)
    elif product.get("subcategory") not in existentes:
        product.pop("subcategory", None)   # trocou de categoria
    return None


def _ajustes_das_fotos(product, novas):
    """Enquadramentos enviados, na mesma sequência de imageOrder."""
    try:
        ordem = json.loads(request.form["imageOrder"])
        ajustes = json.loads(request.form["imageAdjust"])
        pares = list(zip(ordem, ajustes))
    except (KeyError, ValueError, TypeError):
        return
    por_foto = {}
    for item, ajuste in pares:
        if isinstance(item, str) and item.startswith("__nova__"):
            i = item[len("__nova__"):]
            item = novas[int(i)] if i.isdecimal() and int(i) < len(novas) else None
        if isinstance(item, str):
            por_foto[item] = ajuste
    product["photoAdjust"] = por_foto   # _normalize tira o que não vale


_estoque_trava = threading.Lock()


def ajustar_estoque(mudancas, motivo):
    """Soma (ou tira) peças do estoque de quem tem controle de quantidade.

    Recebe {id: quantidade}, negativa para baixar. Devolve o que mudou de fato
    (nunca fica abaixo de zero) e o aviso de publicação, se houver.
    """
    feito = {}
    with _estoque_trava:
        data = load_data()
        for p in data["products"]:
            if not mudancas.get(p["id"]) or "stock" not in p:
                continue
            antes = p["stock"]
            p["stock"] = max(0, antes + mudancas[p["id"]])
            if antes == 0 and p["stock"]:
                p.pop("unavailable", None)
            if p["stock"] != antes:
                feito[p["id"]] = p["stock"] - antes
        if not feito:
            return {}, None
        save_data(data)
        return feito, _auto_publicar(motivo)


@app.route("/api/products/<product_id>/availability", methods=["PUT"])
def set_availability(product_id):
    body = request.json or {}
    situacao = body.get("status")
    if isinstance(body.get("unavailable"), bool):
        situacao = "falta" if body["unavailable"] else "venda"
    if situacao not in SITUACOES:
        return _erro("Dados inválidos.")
    data = load_data()
    product = next((p for p in data["products"] if p["id"] == product_id), None)
    if not product:
        return _erro("Produto não encontrado. Recarregue a página.", 404)
    if situacao == "venda" and product.get("stock") == 0:
        return _erro("O estoque desta peça está em 0. Toque em Editar e informe a quantidade nova.", 409)
    _definir_situacao(product, situacao)
    save_data(data)
    acao = {"venda": "Voltar a vender", "falta": "Marcar em falta", "pausada": "Pausar"}[situacao]
    aviso = _auto_publicar(f"{acao} {product['name'] or 'peça'}")
    return jsonify({"ok": True, "aviso": aviso})


@app.route("/api/products/order", methods=["PUT"])
def reorder_products():
    """Ordem das peças dentro de uma categoria: é a ordem delas na lista."""
    body = request.json or {}
    categoria, ordem = body.get("category"), body.get("order")
    if not isinstance(categoria, str) or not isinstance(ordem, list) \
            or not all(isinstance(i, str) for i in ordem):
        return _erro("Dados inválidos.")
    data = load_data()
    vagas = [i for i, p in enumerate(data["products"]) if (p.get("category") or "") == categoria]
    if not vagas:
        return _erro("Essa categoria não tem peças. Recarregue a página.", 404)
    # Peça cadastrada depois que a tela abriu não está na ordem: fica no fim.
    lugar = {pid: n for n, pid in reversed(list(enumerate(ordem)))}
    pecas = sorted((data["products"][i] for i in vagas),
                   key=lambda p: lugar.get(p["id"], len(ordem)))
    for i, p in zip(vagas, pecas):
        data["products"][i] = p
    save_data(data)
    aviso = _auto_publicar(f"Reordenar {categoria or 'peças sem categoria'}")
    return jsonify({"ok": True, "aviso": aviso})


@app.route("/api/products", methods=["POST"])
def add_product():
    arquivos = _arquivos_enviados()
    problema = _problema_nas_fotos(arquivos)
    if problema:
        return _erro(problema)
    data = load_data()
    product = {
        "id": str(uuid.uuid4()),
        "name": "", "description": "", "price": "", "category": "",
        "image": "",
        "images": [],
    }
    problema = _aplicar_campos(data, product, request.form)
    if problema:
        return _erro(problema)

    product["images"] = _store_images(product["id"], arquivos)
    product["image"] = product["images"][0] if product["images"] else ""
    _ajustes_das_fotos(product, product["images"])

    data["products"].append(product)

    save_data(data)
    aviso = _auto_publicar(f"Cadastrar {product['name'] or 'peça'}")
    return jsonify({"ok": True, "product": product, "aviso": aviso})


@app.route("/api/products/<product_id>", methods=["PUT"])
def update_product(product_id):
    data = load_data()
    product = next((p for p in data["products"] if p["id"] == product_id), None)
    if not product:
        return jsonify({"error": "Produto não encontrado"}), 404

    # A tela manda, em imageOrder, as fotos que ficam e em que ordem. O que
    # sumir dessa lista é apagado do disco. Assim remover, reordenar e
    # acrescentar acontecem numa gravação só, sem rota separada para cada caso.
    atuais = product.get("images") or []
    ordem = request.form.get("imageOrder")
    try:
        pedidas = json.loads(ordem) if ordem is not None else atuais
    except (ValueError, TypeError):
        pedidas = atuais
    if not isinstance(pedidas, list):
        pedidas = atuais

    arquivos = _arquivos_enviados()
    # Peça antiga com fotos demais ainda pode ser editada, só não cresce.
    problema = _problema_nas_fotos(
        arquivos, sum(1 for ref in atuais if ref in pedidas), max(MAX_FOTOS, len(atuais)))
    if problema:
        return _erro(problema)

    problema = _aplicar_campos(data, product, request.form)
    if problema:
        return _erro(problema)

    novas = _store_images(product_id, arquivos)
    if ordem is None:
        final = atuais + novas
    else:
        # A tela não conhece o nome das fotos que estão subindo agora, então
        # marca o lugar delas com __nova__N, na ordem em que foram anexadas.
        # É isso que permite uma foto recém-escolhida já entrar como capa.
        final = []
        for item in pedidas:
            if isinstance(item, str) and item.startswith("__nova__"):
                try:
                    i = int(item[len("__nova__"):])
                except ValueError:
                    continue
                if 0 <= i < len(novas) and novas[i] not in final:
                    final.append(novas[i])
            elif item in atuais and item not in final:
                final.append(item)

        final += [r for r in novas if r not in final]
        for ref in atuais:
            if ref not in final:
                _remove_image(ref)

    product["images"] = final
    product["image"] = final[0] if final else ""
    _ajustes_das_fotos(product, novas)

    save_data(data)
    aviso = _auto_publicar(f"Editar {product['name'] or 'peça'}")
    return jsonify({"ok": True, "product": product, "aviso": aviso})


@app.route("/api/products/<product_id>", methods=["DELETE"])
def delete_product(product_id):
    data = load_data()
    product = next((p for p in data["products"] if p["id"] == product_id), None)
    if not product:
        return jsonify({"error": "Produto não encontrado"}), 404

    for ref in product.get("images") or [product.get("image")]:
        _remove_image(ref)

    data["products"] = [p for p in data["products"] if p["id"] != product_id]
    save_data(data)
    aviso = _auto_publicar(f"Remover {product.get('name') or 'peça'}")
    return jsonify({"ok": True, "aviso": aviso})


# ─── Categorias ───────────────────────────────────────────────────────────────
# A ordem de "categories" é a prioridade em que elas aparecem no site, e
# "pinnedCategories" guarda as fixadas, que vêm antes de todas as outras.
# Cada rota recebe só o que mudou: mandar o catálogo inteiro da tela apagaria
# peças cadastradas em outro aparelho desde que a página foi aberta.
def _nome_categoria(valor):
    return " ".join(valor.split()) if isinstance(valor, str) else ""


def _erro(mensagem, status=400):
    return jsonify({"ok": False, "error": mensagem}), status


def _categoria_igual(data, nome, ignorar=None):
    """Categoria já existente com o mesmo nome, sem diferenciar maiúsculas."""
    return next((c for c in data["categories"]
                 if c != ignorar and c.casefold() == nome.casefold()), None)


def _guardar_icone(data, nome, icone):
    """Vazio volta para a sugestão pelo nome, que é feita em docs/icones.js."""
    if icone:
        data["categoryIcons"][nome] = icone
    else:
        data["categoryIcons"].pop(nome, None)


def _icone_valido(icone):
    return isinstance(icone, str) and re.fullmatch(r"[a-z0-9-]{0,40}", icone)


@app.route("/api/categories", methods=["POST"])
def add_category():
    body = request.json or {}
    nome, icone = _nome_categoria(body.get("name")), body.get("icon", "")
    if not nome:
        return _erro("Informe o nome da categoria.")
    if not _icone_valido(icone):
        return _erro("Desenho inválido.")
    data = load_data()
    if _categoria_igual(data, nome):
        return _erro("Já existe uma categoria com esse nome.", 409)
    data["categories"].append(nome)
    _guardar_icone(data, nome, icone)
    save_data(data)
    return jsonify({"ok": True, "aviso": _auto_publicar(f"Criar categoria {nome}")})


@app.route("/api/categories/icon", methods=["POST"])
def set_category_icon():
    body = request.json or {}
    nome, icone = body.get("name"), body.get("icon", "")
    if not _icone_valido(icone):
        return _erro("Desenho inválido.")
    data = load_data()
    if nome not in data["categories"]:
        return _erro("Categoria não encontrada. Recarregue a página.", 404)
    _guardar_icone(data, nome, icone)
    save_data(data)
    return jsonify({"ok": True, "aviso": _auto_publicar(f"Trocar o desenho de {nome}")})


@app.route("/api/categories/hidden", methods=["POST"])
def hide_category():
    body = request.json or {}
    nome, esconder = body.get("name"), body.get("hidden")
    if not isinstance(esconder, bool):
        return _erro("Dados inválidos.")
    data = load_data()
    if nome not in data["categories"]:
        return _erro("Categoria não encontrada. Recarregue a página.", 404)
    data["hiddenCategories"] = [c for c in data["hiddenCategories"] if c != nome] \
        + ([nome] if esconder else [])
    save_data(data)
    return jsonify({"ok": True, "aviso": _auto_publicar(
        f"{'Esconder' if esconder else 'Mostrar'} categoria {nome}")})


@app.route("/api/categories/subs", methods=["PUT"])
def set_subcategories():
    """Lista completa das subcategorias de uma categoria, na ordem do site.

    Cada item traz o nome novo e, se já existia, o antigo em "from": é o que
    faz as peças acompanharem quando a subcategoria muda de nome.
    """
    body = request.json or {}
    categoria, itens = body.get("category"), body.get("subs")
    if not isinstance(itens, list) or not all(isinstance(i, dict) for i in itens):
        return _erro("Dados inválidos.")
    data = load_data()
    if categoria not in data["categories"]:
        return _erro("Categoria não encontrada. Recarregue a página.", 404)
    nomes = [_nome_categoria(i.get("name"))[:60] for i in itens]
    if not all(nomes):
        return _erro("Informe o nome da subcategoria.")
    if len({n.casefold() for n in nomes}) < len(nomes):
        return _erro("Já existe uma subcategoria com esse nome.", 409)
    troca = {i["from"]: n for i, n in zip(itens, nomes) if isinstance(i.get("from"), str)}
    for p in data["products"]:
        if p.get("category") == categoria and p.get("subcategory"):
            p["subcategory"] = troca.get(p["subcategory"], "")
    data["subcategories"][categoria] = nomes
    data["products"] = [_normalize_product(p) for p in data["products"]]
    save_data(data)
    return jsonify({"ok": True, "aviso": _auto_publicar(f"Subcategorias de {categoria}")})


@app.route("/api/products/subcategory", methods=["PUT"])
def assign_subcategory():
    """Coloca várias peças de uma categoria na mesma subcategoria."""
    body = request.json or {}
    categoria, ids, nome = body.get("category"), body.get("ids"), body.get("name")
    if not isinstance(ids, list) or not isinstance(nome, str):
        return _erro("Dados inválidos.")
    data = load_data()
    if nome and nome not in data["subcategories"].get(categoria, []):
        return _erro("Subcategoria não encontrada. Recarregue a página.", 404)
    for p in data["products"]:
        if p["id"] in ids and p.get("category") == categoria:
            p["subcategory"] = nome
    save_data(data)
    return jsonify({"ok": True, "aviso": _auto_publicar(
        f"Colocar peças em {nome}" if nome else f"Tirar peças da subcategoria em {categoria}")})


@app.route("/api/categories", methods=["PUT"])
def order_categories():
    """Grava a prioridade e as categorias fixadas."""
    body = request.json or {}
    ordem, fixadas = body.get("order"), body.get("pinned")
    if not isinstance(ordem, list) or not isinstance(fixadas, list):
        return _erro("Ordem de categorias inválida.")
    data = load_data()
    atuais = data["categories"]
    # O que a tela não conhecia (criado em outro aparelho) fica no fim.
    data["categories"] = [c for c in ordem if c in atuais] + [c for c in atuais if c not in ordem]
    data["pinnedCategories"] = fixadas
    save_data(data)
    return jsonify({"ok": True, "aviso": _auto_publicar("Ordenar categorias")})


@app.route("/api/categories/rename", methods=["POST"])
def rename_category():
    body = request.json or {}
    antigo, novo = body.get("from"), _nome_categoria(body.get("to"))
    if not novo:
        return _erro("Informe o novo nome da categoria.")
    data = load_data()
    if antigo not in data["categories"]:
        return _erro("Categoria não encontrada. Recarregue a página.", 404)
    if _categoria_igual(data, novo, ignorar=antigo):
        return _erro("Já existe uma categoria com esse nome.", 409)
    if novo == antigo:
        return jsonify({"ok": True, "aviso": None})

    for chave in ("categories", "pinnedCategories", "hiddenCategories"):
        data[chave] = [novo if c == antigo else c for c in data[chave]]
    for chave in ("categoryIcons", "subcategories"):
        if antigo in data[chave]:
            data[chave][novo] = data[chave].pop(antigo)
    for p in data["products"]:
        if p.get("category") == antigo:
            p["category"] = novo
    save_data(data)
    return jsonify({"ok": True, "aviso": _auto_publicar(f"Renomear categoria {antigo} para {novo}")})


@app.route("/api/categories", methods=["DELETE"])
def delete_category():
    nome = (request.json or {}).get("name")
    data = load_data()
    if nome not in data["categories"]:
        return _erro("Categoria não encontrada. Recarregue a página.", 404)
    data["categories"] = [c for c in data["categories"] if c != nome]
    for p in data["products"]:
        if p.get("category") == nome:
            p["category"] = ""
    save_data(data)
    return jsonify({"ok": True, "aviso": _auto_publicar(f"Remover categoria {nome}")})


# ─── Configurador ─────────────────────────────────────────────────────────────
@app.route("/api/config")
def get_config():
    return jsonify(load_config())


@app.route("/api/config", methods=["PUT"])
def put_config():
    body = request.json or {}
    cfg = load_config()
    cfg = _deep_merge(cfg, {
        "server": body.get("server", {}),
        "dataSource": body.get("dataSource", {}),
    })
    try:
        cfg["server"]["port"] = int(cfg["server"]["port"])
    except (TypeError, ValueError):
        cfg["server"]["port"] = 5001
    if cfg["dataSource"]["mode"] not in ("local", "remote"):
        cfg["dataSource"]["mode"] = "local"
    # Servidor remoto sem URL deixaria o painel sem de onde ler os produtos, e
    # a tela abriria vazia sem explicar por quê.
    if cfg["dataSource"]["mode"] == "remote" and not (cfg["dataSource"].get("remoteUrl") or "").strip():
        return jsonify({
            "ok": False,
            "error": "Para usar um servidor remoto, informe a URL do catálogo. "
                     "Sem ela o painel não teria de onde ler os produtos. "
                     "Se você não tem um servidor, use \"Arquivo local\".",
        }), 400
    save_config(cfg)
    return jsonify({"ok": True, "config": cfg, "restart_required": True})


@app.route("/api/test-connection", methods=["POST"])
def test_connection():
    body = request.json or {}
    url = (body.get("remoteUrl") or "").strip()
    token = body.get("remoteToken") or ""
    if not url:
        return jsonify({"ok": False, "error": "Informe a URL do catálogo remoto."})
    try:
        data = _normalize(_remote_request(url, token))
        return jsonify({
            "ok": True,
            "store": data["store"].get("name", ""),
            "products": len(data.get("products", [])),
        })
    except urllib.error.HTTPError as e:
        return jsonify({"ok": False, "error": f"HTTP {e.code}: {e.reason}"})
    except Exception as e:
        return jsonify({"ok": False, "error": str(e)})


# ─── API do catálogo (permite que ESTE servidor seja a fonte remota) ──────────
def _check_api_token():
    required = load_config()["server"].get("apiToken", "")
    if required and hmac.compare_digest(request.headers.get("X-Api-Token", ""), required):
        return True
    if logado():
        return True
    # Sem senha e sem token, a API segue aberta como antes — o que só é seguro
    # porque nesse caso o painel escuta em 127.0.0.1. Com senha configurada
    # (painel hospedado), liberar aqui seria reabrir a porta por outro caminho.
    return not AUTH_ENABLED and not required


@app.route("/api/catalog", methods=["GET"])
def catalog_get():
    if not _check_api_token():
        return jsonify({"error": "Token inválido"}), 401
    return jsonify(load_local())


@app.route("/api/catalog", methods=["PUT"])
def catalog_put():
    if not _check_api_token():
        return jsonify({"error": "Token inválido"}), 401
    save_local(request.json or {})
    return jsonify({"ok": True})


# ─── Juntar catálogos que foram editados em paralelo ──────────────────────────
def _explain_git_error(stderr):
    """Traduz os erros de git mais comuns para algo que dê para agir."""
    t = (stderr or "").lower()
    # Rede primeiro: "access rights" aparece no rodapé de quase toda falha de
    # SSH do git, inclusive quando o problema foi só de conexão.
    if any(x in t for x in ("could not resolve host", "network is unreachable",
                            "timed out", "connection refused", "no route to host",
                            "temporary failure in name resolution")):
        return "Sem conexão com a internet. Conecte e tente publicar de novo."
    if "permission denied" in t or "publickey" in t:
        return ("O GitHub recusou a credencial de publicação. Ela pode ter sido "
                "revogada, ou a pasta 'chave' pode ter ficado de fora ao copiar "
                "o painel. Suas peças continuam salvas aqui — chame o Rafael.")
    if any(x in t for x in ("non-fast-forward", "fetch first", "[rejected]")):
        return ("A outra máquina publicou algo novo nesse meio-tempo. Clique em "
                "Publicar mais uma vez para juntar as alterações e enviar.")
    return (stderr or "").strip() or "Erro ao enviar para o GitHub."


def _merge_names(base, remote, local):
    """Une duas listas de nomes respeitando o que cada lado removeu."""
    b, r, l = set(base), set(remote), set(local)
    keep = (r | l) - (b - (r & l))
    return [n for n in remote if n in keep] + [n for n in local if n in keep and n not in remote]


def _by_id(catalog):
    return {p["id"]: p for p in catalog.get("products", []) if p.get("id")}


def _merge_catalog(base, remote, local):
    """Combina dois catálogos editados ao mesmo tempo em máquinas diferentes.

    Produtos são aditivos: o que cada máquina cadastrou é preservado. O que já
    existia e saiu de um dos lados conta como exclusão. Quando as duas mexeram
    no mesmo produto, vale a versão de quem está publicando agora.
    """
    b, r, l = _by_id(base), _by_id(remote), _by_id(local)

    # Ordem das peças: vale a de quem reordenou; se foram os dois, a de quem
    # publica agora. As que só existem do outro lado entram no fim.
    antes = [i for i in b if i in l]
    primeiro, segundo = (l, r) if antes != [i for i in l if i in b] else (r, l)
    order = list(primeiro) + [i for i in segundo if i not in primeiro]

    products = []
    for pid in order:
        if pid in b and (pid not in r or pid not in l):
            continue  # apagado de um dos lados
        if pid in r and pid in l:
            products.append(l[pid] if l[pid] != b.get(pid) else r[pid])
        else:
            products.append(l[pid] if pid in l else r[pid])

    merged = dict(local)  # loja e contato: vale quem publica
    merged["products"] = products
    merged["nextCode"] = max(c.get("nextCode") or 1 for c in (base, remote, local))

    # Ordem das categorias: vale a de quem reordenou; se foram os dois, a de
    # quem publica agora.
    bc, rc, lc = (c.get("categories", []) for c in (base, remote, local))
    local_reordenou = [c for c in bc if c in lc] != [c for c in lc if c in bc]
    if local_reordenou or rc == bc:
        merged["categories"] = _merge_names(bc, lc, rc)
    else:
        merged["categories"] = _merge_names(bc, rc, lc)

    for chave in ("pinnedCategories", "hiddenCategories"):
        bp, rp, lp = (c.get(chave, []) for c in (base, remote, local))
        merged[chave] = lp if set(lp) != set(bp) else rp

    # Cada categoria segue o lado que mexeu nela; nos dois, quem publica.
    for chave in ("categoryIcons", "subcategories"):
        bi, ri, li = (c.get(chave, {}) for c in (base, remote, local))
        merged[chave] = {c: (li if li.get(c) != bi.get(c) else ri).get(c)
                         for c in {**ri, **li}}
    return _normalize(merged)


def _catalog_stage(repo_dir, stage, rel_path):
    """Lê uma das versões do arquivo em conflito (1=base, 2=remoto, 3=local)."""
    out = _git(repo_dir, "show", f":{stage}:{rel_path}")
    if out.returncode != 0 or not out.stdout.strip():
        # Sem base: o arquivo foi criado nos dois lados. Catálogo vazio como base
        # faz a junção virar simples união, que é o desejado.
        return json.loads(json.dumps(DEFAULT_CATALOG))
    try:
        return _normalize(json.loads(out.stdout))
    except json.JSONDecodeError:
        return None


def _resolve_catalog_conflict(repo_dir, unmerged):
    """Resolve o conflito do products.json juntando os dois catálogos.

    Só age quando o products.json é o único arquivo em conflito: para qualquer
    outra coisa é mais seguro abortar e avisar do que adivinhar.
    """
    rel = PRODUCTS_JSON.relative_to(repo_dir).as_posix()
    if unmerged != [rel]:
        return False
    versions = [_catalog_stage(repo_dir, n, rel) for n in (1, 2, 3)]
    if any(v is None for v in versions):
        return False
    base, remote, local = versions
    with open(PRODUCTS_JSON, "w", encoding="utf-8") as f:
        json.dump(_merge_catalog(base, remote, local), f, ensure_ascii=False, indent=2)
    return _git(repo_dir, "add", rel).returncode == 0


def _sync_with_remote(repo_dir):
    """Traz o que a outra máquina publicou. Devolve (ok, pulled, merged, erro)."""
    fetch = _git(repo_dir, "fetch", "origin")
    if fetch.returncode != 0:
        return False, False, False, _explain_git_error(fetch.stderr)

    upstream = _git(repo_dir, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}")
    ref = upstream.stdout.strip() if upstream.returncode == 0 else "origin/main"

    behind = _git(repo_dir, "rev-list", "--count", f"HEAD..{ref}")
    if behind.returncode != 0 or behind.stdout.strip() == "0":
        return True, False, False, None  # nada novo lá fora

    env = {"GIT_EDITOR": "true"}
    merged = False
    rebase = _git(repo_dir, "rebase", ref, env=env)
    for _ in range(20):
        if rebase.returncode == 0:
            return True, True, merged, None
        unmerged = _git(repo_dir, "diff", "--name-only", "--diff-filter=U").stdout.split()
        if not unmerged:
            # Parou sem conflito: a alteração já existe lá. Pula esse passo.
            rebase = _git(repo_dir, "rebase", "--skip", env=env)
        elif _resolve_catalog_conflict(repo_dir, unmerged):
            merged = True
            rebase = _git(repo_dir, "rebase", "--continue", env=env)
        else:
            break

    _git(repo_dir, "rebase", "--abort")
    return False, False, False, (
        "A outra máquina publicou alterações que batem de frente com as suas. "
        "Nada foi perdido: suas edições continuam salvas aqui. Para resolver, "
        "abra a pasta do projeto no terminal e rode: git status"
    )


# ─── Publicação no GitHub Pages ───────────────────────────────────────────────
def _repo_ready(repo_dir):
    inside = _git(repo_dir, "rev-parse", "--is-inside-work-tree")
    return inside.returncode == 0


@app.route("/api/sync", methods=["POST"])
def sync():
    """Baixa o que as outras máquinas publicaram, sem enviar nada."""
    repo_dir = SITE_DIR.parent
    if not _repo_ready(repo_dir):
        return jsonify({"ok": False, "error": "Não há repositório GitHub configurado."})
    try:
        # Guarda edições ainda não publicadas para o rebase poder rodar.
        _git(repo_dir, "add", "-A")
        if _git(repo_dir, "diff", "--cached", "--quiet").returncode != 0:
            _git(repo_dir, "commit", "-m", "Alterações locais antes de sincronizar")
        ok, pulled, merged, err = _sync_with_remote(repo_dir)
        if not ok:
            return jsonify({"ok": False, "error": err})
        if not pulled:
            return jsonify({"ok": True, "message": "Você já está com a versão mais recente."})
        return jsonify({
            "ok": True,
            "changed": True,
            "message": ("Alterações da outra máquina juntadas ao seu catálogo. "
                        if merged else "Catálogo atualizado com o que a outra máquina publicou. ")
                       + "Recarregue a página para ver.",
        })
    except FileNotFoundError:
        return jsonify({"ok": False, "error": "Git não encontrado. Rode: xcode-select --install"})


def _publicar(message):
    """Envia o catálogo para o site. Devolve o mesmo dicionário que a tela recebe."""
    enviadas = [n for n, quando in list(_fotos_novas.items()) if quando is None]
    resultado = _enviar(message)
    if resultado.get("ok"):
        for nome in enviadas:
            _fotos_novas[nome] = time.time()
    return resultado


def _enviar(message):
    repo_dir = SITE_DIR.parent

    # "Publicar" só faz sentido para enviar ao site online (GitHub Pages).
    # Localmente o catálogo já é atualizado ao salvar — não precisa publicar.
    if not _repo_ready(repo_dir):
        return {
            "ok": False,
            "local_only": True,
            "error": "Ainda não há um repositório GitHub configurado, então não há site online para atualizar. "
                     "As alterações já valem no site local automaticamente. "
                     "Para publicar na internet, siga o guia CONFIGURAR-GITHUB.md.",
        }

    try:
        _git(repo_dir, "add", "-A")
        nothing_new = _git(repo_dir, "diff", "--cached", "--quiet").returncode == 0
        if not nothing_new:
            commit = _git(repo_dir, "commit", "-m", message)
            if commit.returncode != 0:
                return {
                    "ok": False,
                    "error": commit.stderr.strip() or "Erro ao registrar as alterações.",
                }

        # Outra máquina pode ter publicado nesse meio-tempo: junta antes de enviar,
        # senão o push é recusado pelo GitHub.
        ok, pulled, merged, err = _sync_with_remote(repo_dir)
        if not ok:
            return {"ok": False, "error": err}

        ahead = _git(repo_dir, "rev-list", "--count", "@{u}..HEAD")
        if ahead.returncode == 0 and ahead.stdout.strip() == "0":
            if pulled:
                return {
                    "ok": True,
                    "changed": True,
                    "message": "Nada seu para enviar, mas trouxe o que a outra máquina publicou. "
                               "Recarregue a página para ver.",
                }
            return {"ok": True, "message": "Nenhuma alteração para publicar."}

        push = _git(repo_dir, "push")
        if push.returncode != 0:
            return {"ok": False, "error": _explain_git_error(push.stderr)}

        if merged:
            return {
                "ok": True,
                "changed": True,
                "message": "Publicado! As alterações da outra máquina foram juntadas ao seu "
                           "catálogo — recarregue a página para vê-las.",
            }
        return {"ok": True, "message": "Publicado com sucesso no GitHub Pages!"}
    except FileNotFoundError:
        return {"ok": False, "error": "Git não encontrado. Rode: xcode-select --install"}


def _auto_publicar(descricao):
    """No painel hospedado, salva já significa publicar.

    Esses serviços têm disco efêmero: o que ficasse só no servidor sumiria no
    próximo reinício. Devolve um aviso quando o envio falha — a peça continua
    salva, mas quem cadastrou precisa saber que o site não recebeu.
    """
    if not AUTO_PUBLISH:
        return None
    resultado = _publicar(descricao)
    if resultado.get("ok"):
        return None
    return resultado.get("error") or "A peça foi salva, mas o site não recebeu a alteração."


@app.route("/api/publish", methods=["POST"])
def publish():
    body = request.json or {}
    message = body.get("message", "Atualizar catálogo de produtos").strip() or "Atualizar catálogo"
    return jsonify(_publicar(message))


@app.route("/api/git-status")
def git_status():
    repo_dir = SITE_DIR.parent
    try:
        result = subprocess.run(
            ["git", "status", "--porcelain"],
            cwd=repo_dir, capture_output=True, text=True, check=True
        )
        return jsonify({"ok": True, "has_changes": bool(result.stdout.strip())})
    except Exception as e:
        return jsonify({"ok": False, "error": str(e)})


@app.route("/site/<path:filename>")
def site_files(filename):
    pasta, _, nome = filename.partition("/")
    if pasta == "mini":
        foto = nome.removesuffix(".jpg")
        if not (MINI_DIR / nome).is_file():
            pasta, nome, filename = "images", foto, f"images/{foto}"
    else:
        foto = nome
    # "local" é para girar a foto: o navegador só deixa editar imagem daqui.
    if SITE_URL and pasta in ("images", "mini") and "local" not in request.args:
        enviada = _fotos_novas.get(foto, 0)
        if enviada is not None and time.time() - enviada > ESPERA_SITE:
            resp = redirect(f"{SITE_URL}/{pasta}/{quote(nome)}")
            resp.headers["Cache-Control"] = "private, max-age=86400"
            return resp
    return send_from_directory(SITE_DIR, filename)


pedidos.registrar(app, load_data, ajustar_estoque)


if __name__ == "__main__":
    import webbrowser
    import threading

    cfg = load_config()
    host = cfg["server"].get("host", "127.0.0.1")
    port = int(cfg["server"].get("port", 5001))
    open_host = "localhost" if host in ("0.0.0.0", "127.0.0.1", "") else host

    # Escutar fora do 127.0.0.1 expõe o painel à rede. Sem senha, quem chegasse
    # nele apagaria o catálogo e publicaria no site — então melhor não subir.
    if host not in ("127.0.0.1", "localhost", "::1") and not AUTH_ENABLED:
        raise SystemExit(
            f"\nO painel está configurado para escutar em {host}, o que o deixa\n"
            "acessível a outros aparelhos, mas nenhuma senha foi definida.\n\n"
            "Defina uma senha antes de subir assim:\n"
            "    ADMIN_PASSWORD='sua-senha' python admin/app.py\n\n"
            "Ou volte a fonte para 127.0.0.1 na tela de Configurações.\n"
        )

    def open_browser():
        import time
        time.sleep(1)
        webbrowser.open(f"http://{open_host}:{port}")

    threading.Thread(target=open_browser, daemon=True).start()
    print(f"\n✓ Divina Lolla Admin iniciado em http://{open_host}:{port}")
    if host == "0.0.0.0":
        print("  (acessível na rede local por outros dispositivos)")
    print("  Pressione Ctrl+C para parar.\n")
    app.run(debug=False, host=host, port=port)
