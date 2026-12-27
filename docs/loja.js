/* Carrinho, finalização do pedido e área do cliente.
 *
 * O carrinho vive só no aparelho. O servidor entra em cena ao finalizar, ao
 * entrar na conta e ao acompanhar um pedido. Se ele estiver fora do ar, dá
 * para mandar a lista direto pelo WhatsApp: a venda não se perde.
 *
 * Usa de index.html: allProducts, storeContact, esc.
 */
window.Loja = (() => {
  // Dentro do painel ("Ver site") a API está no mesmo endereço.
  const API = (location.pathname.startsWith('/site/') ? '' : 'https://divina-lolla.onrender.com') + '/loja/api';
  const SITE = 'https://divinalollaacessorios.com.br/';
  const MAX_QTD = 99;

  // ── Guardado no aparelho ──
  const ler = (chave, padrao) => {
    try { return JSON.parse(localStorage.getItem(chave)) ?? padrao; } catch { return padrao; }
  };
  const gravar = (chave, valor) => {
    try {
      if (valor === null) localStorage.removeItem(chave);
      else localStorage.setItem(chave, JSON.stringify(valor));
    } catch { /* navegação privada sem armazenamento: vale só nesta visita */ }
  };

  const lido = ler('dl_carrinho', []);
  let carrinho = (Array.isArray(lido) ? lido : [])
    .filter(i => i && typeof i.id === 'string' && Number.isInteger(i.qtd) && i.qtd > 0 && i.qtd <= MAX_QTD);
  let conta = ler('dl_conta', null);              // { token, customer }
  let rascunho = ler('dl_rascunho', {});          // nome e WhatsApp já digitados
  let precosNovos = {};                           // corrigidos pelo servidor
  let tela = null, dados = {}, voltarFoco = null, ocupado = false, pedidoDeTela = 0;

  // ── Utilidades ──
  const $ = id => document.getElementById(id);
  const reais = c => c == null ? 'a combinar'
    : 'R$ ' + (c / 100).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const dataBR = iso => new Date(iso).toLocaleString('pt-BR',
    { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

  // Mesma conta do servidor (_centavos em admin/pedidos.py).
  function centavos(preco) {
    let t = String(preco || '').replace(/[^\d.,]/g, '');
    if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
    const n = parseFloat(t);
    return isNaN(n) ? null : Math.round(n * 100);
  }
  const produto = id => allProducts.find(p => p.id === id);
  const precoDe = p => p.id in precosNovos ? precosNovos[p.id] : centavos(p.price);
  const linhas = () => carrinho.map(i => ({ ...i, p: produto(i.id) })).filter(i => i.p);
  const total = () => linhas().reduce((s, i) => s + (precoDe(i.p) || 0) * i.qtd, 0);

  async function api(caminho, corpo) {
    const corte = new AbortController();
    // O servidor gratuito hiberna e leva até um minuto para acordar.
    const relogio = setTimeout(() => corte.abort(), 90000);
    let res, d;
    try {
      const headers = {};
      if (corpo) headers['Content-Type'] = 'application/json';
      if (conta) headers.Authorization = 'Bearer ' + conta.token;
      res = await fetch(API + caminho, {
        method: corpo ? 'POST' : 'GET', headers, signal: corte.signal,
        body: corpo ? JSON.stringify(corpo) : undefined,
      });
      d = await res.json();
    } catch {
      throw Object.assign(new Error('Não conseguimos falar com a loja agora. Confira sua internet e tente de novo.'), { fora: true });
    } finally { clearTimeout(relogio); }
    if (d.ok) return d;
    if (d.codigo === 'sessao') { conta = null; gravar('dl_conta', null); }
    throw Object.assign(new Error(d.error || 'Algo deu errado. Tente de novo.'),
      { fora: res.status >= 500, ...d });
  }

  // ── WhatsApp ──
  function linkWhats(texto) {
    const d = (storeContact.whatsapp || '').replace(/\D/g, '');
    return d ? `https://wa.me/${d.length <= 11 ? '55' + d : d}?text=${encodeURIComponent(texto)}` : '';
  }
  const linhaItem = (qtd, nome, preco) =>
    `• ${qtd}x ${nome} — ${preco == null ? 'a combinar' : reais(preco * qtd)}`;

  function whatsPedido(o) {
    return linkWhats([
      `Olá! Acabei de fazer o pedido *#${o.number}* no site:`, '',
      ...o.items.map(i => linhaItem(i.quantity, i.name, i.priceCents)), '',
      `*Total: ${reais(o.totalCents)}* (sem o frete)`, `Nome: ${o.name}`,
      ...(o.notes ? [`Observações: ${o.notes}`] : []), '',
      `Acompanhar: ${SITE}#pedido=${o.token}`,
    ].join('\n'));
  }
  function whatsSemServidor() {
    return linkWhats([
      'Olá! Quero fazer este pedido:', '',
      ...linhas().map(i => linhaItem(i.qtd, i.p.name, precoDe(i.p))), '',
      `*Total: ${reais(total())}* (sem o frete)`,
      ...(rascunho.nome ? [`Nome: ${rascunho.nome}`] : []),
      ...(rascunho.obs ? [`Observações: ${rascunho.obs}`] : []),
    ].join('\n'));
  }

  // ── Carrinho ──
  function salvarCarrinho() {
    gravar('dl_carrinho', carrinho);
    const n = carrinho.reduce((s, i) => s + i.qtd, 0);
    document.querySelectorAll('.loja-badge').forEach(b => { b.textContent = n; b.hidden = !n; });
  }

  function adicionar(id) {
    const item = carrinho.find(i => i.id === id);
    if (item) item.qtd = Math.min(MAX_QTD, item.qtd + 1);
    else if (carrinho.length >= 50) return avisar('O carrinho está cheio. Finalize este pedido primeiro.');
    else carrinho.push({ id, qtd: 1 });
    salvarCarrinho();
    avisar('Adicionado ao carrinho', true);
  }

  let relogioAviso;
  function avisar(texto, comBotao) {
    const el = $('loja-aviso');
    el.innerHTML = `<span>${esc(texto)}</span>${comBotao ? '<button data-acao="carrinho">Ver carrinho</button>' : ''}`;
    el.classList.add('aberto');
    clearTimeout(relogioAviso);
    relogioAviso = setTimeout(() => el.classList.remove('aberto'), 3500);
  }

  // Chamado quando o catálogo termina de carregar.
  function catalogoPronto() {
    const antes = carrinho.length;
    carrinho = carrinho.filter(i => produto(i.id));
    salvarCarrinho();
    if (carrinho.length < antes) avisar('Uma peça do seu carrinho saiu do catálogo.');
    if (tela === 'carrinho' || tela === 'finalizar') desenhar();
  }

  // ── Telas ──
  const campo = (id, rotulo, extra, valor = '') => `
    <label class="loja-campo" for="${id}"><span>${rotulo}</span>
      <input id="${id}" name="${id}" value="${esc(valor)}" ${extra}></label>`;
  const etiqueta = o => `<span class="loja-status s-${esc(o.status)}">${esc(o.statusLabel)}</span>`;
  const botaoWhats = (url, texto) => url
    ? `<a class="loja-btn whats" href="${esc(url)}" target="_blank" rel="noopener">${texto}</a>` : '';
  const foto = (src, nome) => src
    ? `<img src="${esc(src)}" alt="${esc(nome)}" loading="lazy" onerror="this.style.visibility='hidden'">`
    : '<div class="sem-foto">💍</div>';
  const listaPedidos = os => os.map(o => `
    <button class="loja-pedido" data-acao="pedido" data-token="${esc(o.token)}">
      <span><strong>Pedido #${o.number}</strong><small>${dataBR(o.createdAt)}</small></span>
      <span class="dir">${o.status ? etiqueta(o) : ''}<small>${reais(o.totalCents)}</small></span>
    </button>`).join('');

  const TELAS = {
    carrinho: {
      titulo: 'Seu carrinho',
      html() {
        const ls = linhas();
        if (!ls.length) return `<div class="loja-vazio"><span>🛍️</span><p>Seu carrinho está vazio.</p>
          <button class="loja-btn" data-acao="fechar">Ver as peças</button></div>`;
        return `<div class="loja-itens">${ls.map(i => `
          <div class="loja-item">${foto(i.p.image, i.p.name)}
            <div class="meio"><strong>${esc(i.p.name)}</strong><small>${reais(precoDe(i.p))}</small>
              <div class="loja-qtd">
                <button data-acao="menos" data-id="${esc(i.id)}" aria-label="Diminuir ${esc(i.p.name)}">−</button>
                <span>${i.qtd}</span>
                <button data-acao="mais" data-id="${esc(i.id)}" aria-label="Aumentar ${esc(i.p.name)}" ${i.qtd >= MAX_QTD ? 'disabled' : ''}>+</button>
                <button class="tirar" data-acao="tirar" data-id="${esc(i.id)}" aria-label="Remover ${esc(i.p.name)}">Remover</button>
              </div></div>
            <b>${precoDe(i.p) == null ? '' : reais(precoDe(i.p) * i.qtd)}</b>
          </div>`).join('')}</div>
          <div class="loja-total"><span>Total das peças</span><strong>${reais(total())}</strong></div>
          <p class="loja-nota">Frete e pagamento são combinados pelo WhatsApp.</p>
          <button class="loja-btn" data-acao="finalizar">Finalizar pedido</button>
          <button class="loja-btn fraco" data-acao="fechar">Continuar comprando</button>`;
      },
    },
    finalizar: {
      titulo: 'Finalizar pedido', volta: 'carrinho',
      html() {
        if (!linhas().length) return TELAS.carrinho.html();
        const c = conta && conta.customer;
        return `<form data-form="finalizar" novalidate>
          ${c ? `<p class="loja-nota">Você entrou como <strong>${esc(c.name)}</strong>. O pedido vai para o seu histórico.</p>`
            : `<p class="loja-nota">Não precisa de conta. Se quiser guardar o histórico,
               <button type="button" class="loja-link" data-acao="entrar" data-depois="finalizar">entre ou crie uma</button>.</p>`}
          ${campo('l-nome', 'Seu nome', 'autocomplete="name" maxlength="80" required', rascunho.nome || (c && c.name) || '')}
          ${campo('l-tel', 'WhatsApp com DDD', 'type="tel" inputmode="tel" autocomplete="tel-national" placeholder="(11) 98888-7777" maxlength="25" required', rascunho.tel || (c && c.phone) || '')}
          <label class="loja-campo" for="l-obs"><span>Observações (opcional)</span>
            <textarea id="l-obs" name="l-obs" rows="3" maxlength="500" placeholder="Cor, tamanho, presente...">${esc(rascunho.obs || '')}</textarea></label>
          <div class="loja-total"><span>Total das peças</span><strong>${reais(total())}</strong></div>
          <div class="loja-erro" role="alert"></div>
          <button class="loja-btn" type="submit">Fazer pedido</button>
          <p class="loja-nota">Depois disso a conversa continua pelo WhatsApp, para combinar frete e pagamento. Usamos seu nome e telefone só para cuidar do pedido.</p>
        </form>`;
      },
    },
    feito: {
      titulo: 'Pedido feito!',
      html() {
        const o = dados.pedido;
        return `<div class="loja-vazio"><span>🎉</span><h3>Pedido #${o.number}</h3>
          <p>Recebemos o seu pedido. Agora mande a mensagem para a loja e combine frete e pagamento.</p></div>
          ${botaoWhats(whatsPedido(o), 'Continuar no WhatsApp')}
          <button class="loja-btn fraco" data-acao="pedido" data-token="${esc(o.token)}">Acompanhar o pedido</button>`;
      },
    },
    pedido: {
      titulo: 'Seu pedido', volta: 'conta',
      async carregar(eh) { const d = await api('/pedidos/' + encodeURIComponent(dados.token)); if (eh()) dados.pedido = d.order; },
      html() {
        const o = dados.pedido;
        return `<div class="loja-cab"><div><h3>Pedido #${o.number}</h3><small>${dataBR(o.createdAt)}</small></div>${etiqueta(o)}</div>
          <div class="loja-itens">${o.items.map(i => `
            <div class="loja-item">${foto(i.image, i.name)}
              <div class="meio"><strong>${esc(i.name)}</strong><small>${i.quantity} × ${reais(i.priceCents)}</small></div>
              <b>${i.priceCents == null ? '' : reais(i.priceCents * i.quantity)}</b></div>`).join('')}</div>
          <div class="loja-total"><span>Total das peças</span><strong>${reais(o.totalCents)}</strong></div>
          ${o.notes ? `<p class="loja-nota">Observações: ${esc(o.notes)}</p>` : ''}
          <h4>Andamento</h4>
          <ol class="loja-andamento">${o.events.map(e => `<li><strong>${esc(e.statusLabel)}</strong><small>${dataBR(e.at)}</small></li>`).join('')}</ol>
          ${botaoWhats(linkWhats(`Olá! Quero falar sobre o pedido *#${o.number}*.`), 'Falar com a loja')}`;
      },
    },
    conta: {
      titulo: 'Meus pedidos',
      async carregar(eh) {
        if (!conta) return;
        const d = await api('/meus-pedidos');
        if (!eh()) return;
        dados.pedidos = d.orders;
        conta.customer = d.customer;
        gravar('dl_conta', conta);
      },
      html() {
        if (!conta) return TELAS.entrar.html();
        const c = conta.customer;
        return `<div class="loja-cab"><div><h3>Olá, ${esc(c.name.split(' ')[0])}</h3><small>${esc(c.email || c.phone)}</small></div>
            <button class="loja-link" data-acao="sair">Sair</button></div>
          ${dados.pedidos.length ? listaPedidos(dados.pedidos)
            : '<div class="loja-vazio"><span>📦</span><p>Seus próximos pedidos aparecem aqui.</p></div>'}
          <button class="loja-link" data-acao="senha">Trocar minha senha</button>`;
      },
    },
    entrar: {
      titulo: 'Sua conta',
      html() {
        const nova = dados.nova, locais = ler('dl_pedidos', []);
        return `<div class="loja-abas" role="tablist">
            <button role="tab" aria-selected="${!nova}" data-acao="aba" data-nova="">Entrar</button>
            <button role="tab" aria-selected="${!!nova}" data-acao="aba" data-nova="1">Criar conta</button></div>
          <form data-form="${nova ? 'criar' : 'entrar'}" novalidate>
            ${nova ? campo('l-cnome', 'Seu nome', 'autocomplete="name" maxlength="80" required', rascunho.nome || '') : ''}
            ${campo('l-login', 'E-mail ou telefone com DDD', 'autocomplete="username" autocapitalize="none" maxlength="200" required')}
            ${campo('l-senha', nova ? 'Crie uma senha (8 caracteres ou mais)' : 'Senha', `type="password" autocomplete="${nova ? 'new' : 'current'}-password" maxlength="200" required`)}
            <div class="loja-erro" role="alert"></div>
            <button class="loja-btn" type="submit">${nova ? 'Criar conta' : 'Entrar'}</button>
          </form>
          ${nova ? '' : `<p class="loja-nota">Esqueceu a senha? ${linkWhats('') ? `<a href="${esc(linkWhats('Olá! Esqueci a senha da minha conta no site.'))}" target="_blank" rel="noopener">Peça uma nova pelo WhatsApp</a>.` : 'Fale com a loja.'}</p>`}
          ${locais.length ? `<h4>Pedidos feitos neste aparelho</h4>${listaPedidos(locais)}` : ''}`;
      },
    },
    senha: {
      titulo: 'Trocar senha', volta: 'conta',
      html: () => `<form data-form="senha" novalidate>
        ${campo('l-atual', 'Senha atual', 'type="password" autocomplete="current-password" maxlength="200" required')}
        ${campo('l-nova', 'Senha nova (8 caracteres ou mais)', 'type="password" autocomplete="new-password" maxlength="200" required')}
        <div class="loja-erro" role="alert"></div>
        <button class="loja-btn" type="submit">Salvar</button></form>`,
    },
  };

  function desenhar() {
    $('loja-titulo').textContent = TELAS[tela].titulo;
    $('loja-voltar').hidden = !TELAS[tela].volta;
    $('loja-corpo').innerHTML = TELAS[tela].html();
  }

  async function abrir(nome, extra = {}) {
    const painel = $('loja-painel');
    if (!painel.classList.contains('aberto')) voltarFoco = document.activeElement;
    tela = nome;
    dados = extra;
    const vez = ++pedidoDeTela, eh = () => vez === pedidoDeTela;
    painel.classList.add('aberto');
    painel.setAttribute('aria-hidden', 'false');
    $('loja-fundo').classList.add('aberto');
    $('loja-aviso').classList.remove('aberto');
    document.body.style.overflow = 'hidden';
    if (TELAS[nome].carregar) {
      $('loja-titulo').textContent = TELAS[nome].titulo;
      $('loja-voltar').hidden = !TELAS[nome].volta;
      $('loja-corpo').innerHTML = '<div class="loja-vazio"><div class="loja-giro"></div><p>Carregando... A primeira vez pode levar até um minuto.</p></div>';
      try {
        await TELAS[nome].carregar(eh);
      } catch (e) {
        if (!eh()) return;
        if (e.codigo === 'sessao') return abrir('entrar');
        $('loja-corpo').innerHTML = `<div class="loja-vazio"><p>${esc(e.message)}</p>
          <button class="loja-btn" data-acao="repetir">Tentar de novo</button></div>`;
        return;
      }
      if (!eh()) return;
    }
    desenhar();
    $('loja-corpo').scrollTop = 0;
    $('loja-fechar').focus({ preventScroll: true });
  }

  function fechar() {
    if (!tela) return;
    tela = null;
    pedidoDeTela++;
    $('loja-painel').classList.remove('aberto');
    $('loja-painel').setAttribute('aria-hidden', 'true');
    $('loja-fundo').classList.remove('aberto');
    // O detalhe da peça pode continuar aberto por baixo.
    document.body.style.overflow = $('modal-overlay').classList.contains('open') ? 'hidden' : '';
    if (location.hash.startsWith('#pedido=')) history.replaceState(null, '', location.pathname + location.search);
    if (voltarFoco) voltarFoco.focus({ preventScroll: true });
  }

  // ── Envio dos formulários ──
  function idDoEnvio(corpo) {
    // Repetir o mesmo pedido usa o mesmo id, e o servidor não duplica. Se algo
    // mudou, é outro pedido.
    const chave = JSON.stringify(corpo);
    let envio = ler('dl_envio', null);
    if (!envio || envio.chave !== chave) {
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      envio = { chave, id: [...bytes].map(b => b.toString(16).padStart(2, '0')).join('') };
      gravar('dl_envio', envio);
    }
    return envio.id;
  }

  const ENVIOS = {
    async finalizar() {
      const corpo = {
        name: rascunho.nome, phone: rascunho.tel, notes: rascunho.obs,
        items: linhas().map(i => ({ id: i.id, quantity: i.qtd })), totalCents: total(),
      };
      const { order } = await api('/pedidos', { ...corpo, requestId: idDoEnvio(corpo) });
      if (!conta) {
        const { number, token, createdAt, totalCents } = order;
        gravar('dl_pedidos', [{ number, token, createdAt, totalCents }, ...ler('dl_pedidos', [])].slice(0, 30));
      }
      gravar('dl_envio', null);
      carrinho = [];
      delete rascunho.obs;
      gravar('dl_rascunho', rascunho);
      salvarCarrinho();
      await abrir('feito', { pedido: order });
      // Alguns navegadores bloqueiam; o botão da tela cobre esse caso.
      const url = whatsPedido(order);
      if (url) window.open(url, '_blank', 'noopener');
    },
    async entrar(f) { await iniciarSessao('/entrar', { login: f['l-login'].value, password: f['l-senha'].value }); },
    async criar(f) {
      await iniciarSessao('/conta', { name: f['l-cnome'].value, login: f['l-login'].value, password: f['l-senha'].value });
    },
    async senha(f) {
      await api('/senha', { current: f['l-atual'].value, new: f['l-nova'].value });
      await abrir('conta');
      avisar('Senha trocada.');
    },
  };

  async function iniciarSessao(caminho, corpo) {
    const depois = dados.depois;
    const d = await api(caminho, corpo);
    conta = { token: d.token, customer: d.customer };
    gravar('dl_conta', conta);
    await abrir(depois || 'conta');
  }

  async function enviar(form) {
    if (ocupado) return;
    const erro = form.querySelector('.loja-erro'), botao = form.querySelector('[type=submit]');
    erro.innerHTML = '';
    const falta = [...form.querySelectorAll('[required]')].find(i => !i.value.trim());
    if (falta) {
      erro.textContent = 'Preencha: ' + falta.closest('label').querySelector('span').textContent + '.';
      falta.focus();
      return;
    }
    ocupado = true;
    const texto = botao.textContent;
    botao.disabled = true;
    botao.textContent = 'Enviando...';
    const demora = setTimeout(() => { botao.textContent = 'Acordando o servidor, aguarde...'; }, 6000);
    try {
      await ENVIOS[form.dataset.form](form.elements);
    } catch (e) {
      if (e.codigo === 'mudou') {
        Object.assign(precosNovos, e.precos);
        carrinho = carrinho.filter(i => !e.indisponiveis.includes(i.id));
        salvarCarrinho();
        if (tela === 'finalizar') await abrir('carrinho');
        avisar(e.message);
      } else if (e.codigo === 'sessao' && form.dataset.form === 'senha') {
        await abrir('entrar');
      } else {
        erro.textContent = e.codigo === 'sessao'
          ? 'Sua sessão terminou. Entre de novo, ou toque em Fazer pedido para seguir sem conta.' : e.message;
        if (e.fora && form.dataset.form === 'finalizar') {
          erro.insertAdjacentHTML('beforeend', botaoWhats(whatsSemServidor(), 'Enviar o pedido direto pelo WhatsApp'));
        }
      }
    } finally {
      clearTimeout(demora);
      ocupado = false;
      botao.disabled = false;
      botao.textContent = texto;
    }
  }

  function guardarRascunho() {
    const f = document.querySelector('[data-form=finalizar]');
    if (!f) return;
    rascunho = { nome: f.elements['l-nome'].value.trim(), tel: f.elements['l-tel'].value.trim(), obs: f.elements['l-obs'].value.trim() };
    gravar('dl_rascunho', rascunho);
  }

  // ── Toques ──
  const ACOES = {
    fechar, carrinho: () => abrir('carrinho'), finalizar: () => abrir('finalizar'),
    voltar: () => abrir(TELAS[tela].volta),
    conta: () => abrir('conta'), senha: () => abrir('senha'),
    entrar: b => abrir('entrar', { depois: b.dataset.depois }),
    aba: b => { dados.nova = !!b.dataset.nova; tela = 'entrar'; desenhar(); },
    pedido: b => abrir('pedido', { token: b.dataset.token }),
    repetir: () => abrir(tela, dados),
    mais: b => mudar(b.dataset.id, 1), menos: b => mudar(b.dataset.id, -1),
    tirar: b => mudar(b.dataset.id, -MAX_QTD),
    sair() {
      api('/sair', {}).catch(() => {});   // o cabeçalho é montado antes de limpar
      conta = null;
      gravar('dl_conta', null);
      // Aparelho pode ser compartilhado: some também com o nome e o telefone.
      rascunho = {};
      gravar('dl_rascunho', null);
      abrir('entrar');
    },
  };

  function mudar(id, quanto) {
    const i = carrinho.find(x => x.id === id);
    if (!i) return;
    i.qtd = Math.min(MAX_QTD, i.qtd + quanto);
    carrinho = carrinho.filter(x => x.qtd > 0);
    salvarCarrinho();
    desenhar();
  }

  function pedidoDoLink() {
    const m = location.hash.match(/^#pedido=([\w-]+)$/);
    if (m) abrir('pedido', { token: m[1] });
  }

  document.addEventListener('DOMContentLoaded', () => {
    document.body.insertAdjacentHTML('beforeend', `
      <div class="loja-fundo" id="loja-fundo" data-acao="fechar"></div>
      <aside class="loja-painel" id="loja-painel" role="dialog" aria-modal="true" aria-labelledby="loja-titulo" aria-hidden="true">
        <header><button id="loja-voltar" data-acao="voltar" aria-label="Voltar" hidden>←</button>
          <h2 id="loja-titulo"></h2><button id="loja-fechar" data-acao="fechar" aria-label="Fechar">✕</button></header>
        <div class="loja-corpo" id="loja-corpo"></div>
      </aside>
      <div class="loja-aviso" id="loja-aviso" role="status"></div>`);
    document.addEventListener('click', e => {
      const b = e.target.closest('[data-acao]');
      if (b && ACOES[b.dataset.acao]) { e.preventDefault(); ACOES[b.dataset.acao](b); }
    });
    document.addEventListener('submit', e => {
      if (!e.target.dataset.form) return;
      e.preventDefault();
      guardarRascunho();
      enviar(e.target);
    });
    $('loja-corpo').addEventListener('input', () => {
      guardarRascunho();
      const erro = $('loja-corpo').querySelector('.loja-erro');
      if (erro && !ocupado) erro.innerHTML = '';
    });
    document.addEventListener('keydown', e => {
      if (!tela) return;
      if (e.key === 'Escape') { e.stopPropagation(); fechar(); }
      if (e.key === 'Tab') {
        const f = [...$('loja-painel').querySelectorAll('button, a[href], input, textarea')].filter(x => !x.disabled && x.offsetParent);
        const ponta = e.shiftKey ? f[0] : f[f.length - 1];
        if (document.activeElement === ponta) { e.preventDefault(); (e.shiftKey ? f[f.length - 1] : f[0]).focus(); }
      }
    }, true);
    window.addEventListener('hashchange', pedidoDoLink);
    // Outra aba do mesmo navegador mexeu no carrinho.
    window.addEventListener('storage', e => {
      if (e.key !== 'dl_carrinho') return;
      carrinho = ler('dl_carrinho', []);
      salvarCarrinho();
      if (tela === 'carrinho') desenhar();
    });
    salvarCarrinho();
    pedidoDoLink();
    // Começa a acordar o servidor enquanto a pessoa ainda escolhe as peças.
    fetch(API + '/ping').catch(() => {});
  });

  return {
    abrir, catalogoPronto,
    botao: (p, classe) => `<button class="loja-add ${classe}" aria-label="Adicionar ${esc(p.name)} ao carrinho"
      onclick="event.stopPropagation();Loja.adicionar('${esc(p.id)}')">🛍️ <span>Adicionar</span></button>`,
    adicionar,
  };
})();
