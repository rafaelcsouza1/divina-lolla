/* Carrinho, finalização do pedido e área do cliente.
 *
 * O carrinho vive só no aparelho. O servidor entra em cena ao finalizar, ao
 * entrar na conta e ao acompanhar um pedido. Se ele estiver fora do ar, dá
 * para mandar a lista direto pelo WhatsApp: a venda não se perde.
 *
 * Usa de index.html: allProducts, storeContact, esc, enquadre.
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
  let favoritos = ler('dl_favoritos', []);        // ids; cópia do que está na conta
  if (!conta || !Array.isArray(favoritos)) favoritos = [];
  let avisos = ler('dl_avisos', []);              // peças em que já pediu aviso
  if (!Array.isArray(avisos)) avisos = [];
  let avisoPendente = null;
  let favPendente = null, filaFav = Promise.resolve();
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
  // A promoção só vale se for menor que o preço normal (_preco em pedidos.py).
  function preco(p) {
    const cheio = centavos(p.price), promo = centavos(p.promoPrice);
    return { cheio, promo: promo && cheio && promo < cheio ? promo : null };
  }
  const precoDe = p => {
    if (p.id in precosNovos) return precosNovos[p.id];
    const { cheio, promo } = preco(p);
    return promo || cheio;
  };
  const precoItem = p => `${preco(p).promo && precoDe(p) < preco(p).cheio ? `<s>${reais(preco(p).cheio)}</s> ` : ''}${reais(precoDe(p))}`;
  const limite = p => Math.min(MAX_QTD, p.stock ?? MAX_QTD);
  const soTemos = p => `Só temos ${limite(p)} em estoque.`;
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
    if (d.codigo === 'sessao') { conta = null; gravar('dl_conta', null); guardarFavoritos([]); }
    throw Object.assign(new Error(d.error || 'Algo deu errado. Tente de novo.'),
      { fora: res.status >= 500, ...d });
  }

  // ── WhatsApp ──
  function linkWhats(texto) {
    const d = (storeContact.whatsapp || '').replace(/\D/g, '');
    return d ? `https://wa.me/${d.length <= 11 ? '55' + d : d}?text=${encodeURIComponent(texto)}` : '';
  }
  const cod = c => c ? `<span class="loja-cod">${esc(c)}</span>` : '';
  const linhaItem = (qtd, nome, preco, codigo) =>
    `• ${qtd}x ${nome}${codigo ? ` (${codigo})` : ''} — ${preco == null ? 'a combinar' : reais(preco * qtd)}`;

  function whatsPedido(o) {
    return linkWhats([
      `Olá! Acabei de fazer o pedido *#${o.number}* no site:`, '',
      ...o.items.map(i => linhaItem(i.quantity, i.name, i.priceCents, i.code)), '',
      `*Total: ${reais(o.totalCents)}* (sem o frete)`, `Nome: ${o.name}`,
      ...(o.notes ? [`Observações: ${o.notes}`] : []), '',
      `Acompanhar: ${SITE}#pedido=${o.token}`,
    ].join('\n'));
  }
  function whatsSemServidor() {
    return linkWhats([
      'Olá! Quero fazer este pedido:', '',
      ...linhas().map(i => linhaItem(i.qtd, i.p.name, precoDe(i.p), i.p.code)), '',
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

  const disponivel = id => { const p = produto(id); return !!p && !p.unavailable; };

  function adicionar(id) {
    if (!disponivel(id)) return avisar('Esta peça está indisponível no momento.');
    const item = carrinho.find(i => i.id === id);
    if (item && item.qtd >= limite(produto(id))) return avisar(produto(id).stock ? soTemos(produto(id)) : 'Essa é a quantidade máxima.');
    if (item) item.qtd += 1;
    else if (carrinho.length >= 50) return avisar('O carrinho está cheio. Finalize este pedido primeiro.');
    else carrinho.push({ id, qtd: 1 });
    salvarCarrinho();
    avisar('Adicionado ao carrinho', 'carrinho');
  }

  let relogioAviso;
  function avisar(texto, ver) {
    const el = $('loja-aviso');
    el.innerHTML = `<span>${esc(texto)}</span>${ver ? `<button data-acao="${ver}">Ver ${ver}</button>` : ''}`;
    el.classList.add('aberto');
    clearTimeout(relogioAviso);
    relogioAviso = setTimeout(() => el.classList.remove('aberto'), 3500);
  }

  // ── Favoritos ──
  const CORACAO = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.500C5 15.500 2.500 12 2.500 8.300 2.500 5.500 4.700 3.500 7.200 3.500c2 0 3.700 1.100 4.800 3 1.100-1.900 2.800-3 4.800-3 2.500 0 4.700 2 4.700 4.800 0 3.700-2.500 7.200-9.500 12.200z"/></svg>';

  function coracao(p, classe) {
    const sim = favoritos.includes(p.id);
    return `<button class="loja-coracao ${classe}" data-fav="${esc(p.id)}" aria-pressed="${sim}"
      aria-label="Favoritar ${esc(p.name)}" onclick="event.stopPropagation();Loja.favoritar('${esc(p.id)}')">${CORACAO}</button>`;
  }

  function guardarFavoritos(lista) {
    favoritos = lista;
    gravar('dl_favoritos', lista.length ? lista : null);
    document.querySelectorAll('[data-fav]').forEach(b => b.setAttribute('aria-pressed', lista.includes(b.dataset.fav)));
  }
  const definirFavorito = (id, sim) =>
    guardarFavoritos(sim ? [id, ...favoritos.filter(f => f !== id)] : favoritos.filter(f => f !== id));

  function favoritar(id) {
    if (!conta) return convidar(id);
    const sim = !favoritos.includes(id);
    // O coração muda na hora; o servidor pode levar um minuto para acordar.
    definirFavorito(id, sim);
    avisar(sim ? 'Salvo nos seus favoritos' : 'Removido dos favoritos', sim && tela !== 'favoritos' ? 'favoritos' : '');
    // Um de cada vez, para dois toques seguidos não chegarem trocados.
    filaFav = filaFav.then(() => api('/favoritos', { id, on: sim })).catch(e => {
      if (e.codigo === 'sessao') { if (!tela) convidar(id); return; }
      if (favoritos.includes(id) === sim) definirFavorito(id, !sim);
      avisar(e.message);
    });
  }

  // ── Me avise quando voltar ──
  const SINO = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16.500V11a6 6 0 0 1 12 0v5.500l1.500 2h-15zM10 21h4M12 5V3"/></svg>';
  const rotuloAviso = sim => sim ? '✓ <span>Aviso pedido</span>' : `${SINO} <span>Me avise quando voltar</span>`;

  function guardarAvisos(lista) {
    avisos = lista;
    gravar('dl_avisos', lista.length ? lista : null);
    document.querySelectorAll('[data-avise]').forEach(b => {
      const sim = lista.includes(b.dataset.avise);
      b.innerHTML = rotuloAviso(sim);
      b.classList.toggle('feito', sim);
    });
  }

  async function registrarAviso(id, dadosPessoa) {
    try {
      await api('/avisos', { id, ...dadosPessoa });
    } catch (e) {
      if (e.codigo !== 'voltou') throw e;
      fecharConvite();
      return avisar(e.message);
    }
    guardarAvisos([id, ...avisos.filter(a => a !== id)]);
    return true;
  }

  async function meAvise(id) {
    if (avisos.includes(id)) return avisar('Você já está na lista. Avisaremos quando voltar.');
    if (!conta) return pedirContato(id);
    avisar('Colocando você na lista...');
    try {
      if (await registrarAviso(id)) avisar('Pronto! Avisaremos você quando essa peça voltar.');
    } catch (e) {
      if (e.codigo === 'sessao') pedirContato(id);
      else avisar(e.message);
    }
  }

  const arteAviso = p => `<div class="arte ${p.image ? '' : 'so'}">
      ${p.image ? `<img src="${esc(p.image)}" alt="">` : ''}<b class="sino">${SINO}</b></div>`;

  function pedirContato(id) {
    const p = produto(id);
    if (!p) return;
    abrirConvite(`${arteAviso(p)}
      <h2 id="loja-convite-titulo">Avisamos você!</h2>
      <p>Deixe seu contato e falaremos com você quando <strong>${esc(p.name)}</strong> voltar.</p>
      <form data-form="avise" data-id="${esc(id)}" novalidate>
        ${campo('l-anome', 'Seu nome', 'autocomplete="name" maxlength="80" required', rascunho.nome || '')}
        ${campo('l-acontato', 'E-mail ou WhatsApp com DDD', 'autocomplete="on" autocapitalize="none" maxlength="200" required', rascunho.tel || '')}
        <div class="loja-erro" role="alert"></div>
        <button class="loja-btn" type="submit">Quero receber o aviso</button>
      </form>
      <button class="loja-link" data-acao="entrarAviso">Já tenho conta</button>
      <small>Usamos seu contato só para avisar sobre esta peça.</small>`);
    avisoPendente = id;
    // No computador já dá para digitar; no celular o teclado cobriria a tela.
    if (matchMedia('(pointer: fine)').matches) $('l-anome').focus({ preventScroll: true });
  }

  // Convite para quem ainda não entrou.
  function convidar(id) {
    const p = id && produto(id);
    abrirConvite(`
      <div class="arte ${p && p.image ? '' : 'so'}">
        <i>${CORACAO}</i><i>${CORACAO}</i><i>${CORACAO}</i>
        ${p && p.image ? `<img src="${esc(p.image)}" alt="">` : ''}
        <b>${CORACAO}</b>
      </div>
      <h2 id="loja-convite-titulo">${p ? 'Amou essa peça?' : 'Suas peças favoritas'}</h2>
      <p>${p ? `Entre na sua conta e a gente guarda <strong>${esc(p.name)}</strong> nos seus favoritos.`
        : 'Entre na sua conta para guardar as peças que você mais gostou.'}</p>
      <ul><li><span>💗</span>Sua lista em qualquer aparelho</li><li><span>📦</span>Seus pedidos em um só lugar</li></ul>
      <button class="loja-btn" data-acao="criarConta">Criar minha conta grátis</button>
      <button class="loja-btn fraco" data-acao="jaTenho">Já tenho conta</button>
      <small>Basta um e-mail ou telefone. Para comprar, a conta não é obrigatória.</small>`);
    favPendente = p ? id : null;
    $('loja-convite').querySelector('.loja-btn').focus({ preventScroll: true });
  }

  function abrirConvite(html) {
    const el = $('loja-convite');
    if (!tela && !el.classList.contains('aberto')) voltarFoco = document.activeElement;
    favPendente = avisoPendente = null;
    el.innerHTML = `<div class="cartao">
      <button class="fechar" data-acao="fecharConvite" aria-label="Fechar">✕</button>${html}</div>`;
    $('loja-aviso').classList.remove('aberto');
    el.classList.add('aberto');
    el.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    el.querySelector('.fechar').focus({ preventScroll: true });
  }

  function esconderConvite() {
    $('loja-convite').classList.remove('aberto');
    $('loja-convite').setAttribute('aria-hidden', 'true');
  }
  function fecharConvite() {
    esconderConvite();
    favPendente = avisoPendente = null;
    if (tela) return;
    soltarRolagem();
    if (voltarFoco) voltarFoco.focus({ preventScroll: true });
  }
  // O detalhe da peça pode continuar aberto por baixo.
  const soltarRolagem = () => {
    document.body.style.overflow = $('modal-overlay').classList.contains('open') ? 'hidden' : '';
  };

  // Devolve se precisou diminuir alguma quantidade.
  function caberNoEstoque() {
    const demais = linhas().filter(i => i.qtd > limite(i.p));
    demais.forEach(i => { carrinho.find(x => x.id === i.id).qtd = limite(i.p); });
    return demais.length > 0;
  }

  // Chamado quando o catálogo termina de carregar.
  function catalogoPronto() {
    const antes = carrinho.length;
    carrinho = carrinho.filter(i => disponivel(i.id));
    const sobrou = caberNoEstoque();
    salvarCarrinho();
    if (carrinho.length < antes) avisar('Uma peça do seu carrinho não está mais disponível.');
    else if (sobrou) avisar('Ajustamos seu carrinho ao que temos em estoque.');
    // Voltou: se faltar de novo um dia, dá para pedir outro aviso.
    guardarAvisos(avisos.filter(id => !disponivel(id)));
    if (['carrinho', 'finalizar', 'favoritos'].includes(tela) && !$('loja-corpo').querySelector('.loja-giro')) desenhar();
  }

  // ── Telas ──
  const campo = (id, rotulo, extra, valor = '') => `
    <label class="loja-campo" for="${id}"><span>${rotulo}</span>
      <input id="${id}" name="${id}" value="${esc(valor)}" ${extra}></label>`;
  const etiqueta = o => `<span class="loja-status s-${esc(o.status)}">${esc(o.statusLabel)}</span>`;
  const botaoWhats = (url, texto) => url
    ? `<a class="loja-btn whats" href="${esc(url)}" target="_blank" rel="noopener">${texto}</a>` : '';
  const foto = (src, nome, raio = 12) => src
    ? `<img src="${esc(src)}" alt="${esc(nome)}"${enquadre(src, raio)} loading="lazy" onerror="this.style.visibility='hidden'">`
    : '<div class="sem-foto">💍</div>';
  const listaPedidos = os => os.map(o => `
    <button class="loja-pedido" data-acao="pedido" data-token="${esc(o.token)}">
      <span><strong>Pedido #${o.number}</strong><small>${dataBR(o.createdAt)}</small></span>
      <span class="dir">${o.status ? etiqueta(o) : ''}<small>${reais(o.totalCents)}</small></span>
    </button>`).join('');

  const abasConta = atual => `<div class="loja-abas">
      <button aria-selected="${atual === 'conta'}" data-acao="conta">Meus pedidos</button>
      <button aria-selected="${atual === 'favoritos'}" data-acao="favoritos">Favoritos</button></div>`;

  const TELAS = {
    favoritos: {
      titulo: 'Meus favoritos',
      async carregar(eh) {
        await filaFav;
        const d = await api('/favoritos');
        if (eh()) guardarFavoritos(d.favorites);
      },
      html() {
        const ps = favoritos.map(produto).filter(Boolean);
        return abasConta('favoritos') + (ps.length ? `<div class="loja-itens">${ps.map(p => `
          <div class="loja-item">
            <button class="loja-ver" data-acao="verPeca" data-id="${esc(p.id)}" aria-label="Ver ${esc(p.name)}">${foto(p.image, '')}</button>
            <div class="meio"><strong>${esc(p.name)}</strong><small>${precoItem(p)}${cod(p.code)}</small>
              ${p.unavailable ? `<small>Indisponível</small><button class="loja-link loja-avise-link" data-acao="avise" data-id="${esc(p.id)}">Me avise quando voltar</button>`
                : `<button class="loja-link" data-acao="comprar" data-id="${esc(p.id)}">Adicionar ao carrinho</button>`}</div>
            ${coracao(p, '')}
          </div>`).join('')}</div>`
          : `<div class="loja-vazio"><span>💗</span><p>Toque no coração das peças que você gostar e elas aparecem aqui.</p>
            <button class="loja-btn" data-acao="fechar">Ver as peças</button></div>`);
      },
    },
    carrinho: {
      titulo: 'Seu carrinho',
      html() {
        const ls = linhas();
        if (!ls.length) return `<div class="loja-vazio"><span>🛍️</span><p>Seu carrinho está vazio.</p>
          <button class="loja-btn" data-acao="fechar">Ver as peças</button></div>`;
        return `<div class="loja-itens">${ls.map(i => `
          <div class="loja-item">${foto(i.p.image, i.p.name)}
            <div class="meio"><strong>${esc(i.p.name)}</strong><small>${precoItem(i.p)}${cod(i.p.code)}</small>
              <div class="loja-qtd">
                <button data-acao="menos" data-id="${esc(i.id)}" aria-label="Diminuir ${esc(i.p.name)}">−</button>
                <span>${i.qtd}</span>
                <button data-acao="mais" data-id="${esc(i.id)}" aria-label="Aumentar ${esc(i.p.name)}" ${i.qtd >= limite(i.p) ? 'disabled' : ''}>+</button>
                <button class="tirar" data-acao="tirar" data-id="${esc(i.id)}" aria-label="Remover ${esc(i.p.name)}">Remover</button>
              </div>${i.p.stock && i.qtd >= i.p.stock ? `<small>${soTemos(i.p)}</small>` : ''}</div>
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
              <div class="meio"><strong>${esc(i.name)}</strong><small>${i.quantity} × ${reais(i.priceCents)}${cod(i.code)}</small></div>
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
        if (d.favorites) guardarFavoritos(d.favorites);
        conta.customer = d.customer;
        gravar('dl_conta', conta);
      },
      html() {
        if (!conta) return TELAS.entrar.html();
        const c = conta.customer;
        return `<div class="loja-cab"><div><h3>Olá, ${esc(c.name.split(' ')[0])}</h3><small>${esc(c.email || c.phone)}</small></div>
            <button class="loja-link" data-acao="sair">Sair</button></div>
          ${abasConta('conta')}
          ${dados.pedidos.length ? listaPedidos(dados.pedidos)
            : '<div class="loja-vazio"><span>📦</span><p>Seus próximos pedidos aparecem aqui.</p></div>'}
          <button class="loja-link" data-acao="senha">Trocar minha senha</button>`;
      },
    },
    entrar: {
      titulo: 'Sua conta',
      html() {
        const nova = dados.nova, locais = ler('dl_pedidos', []);
        const p = favPendente && produto(favPendente);
        return `${p ? `<div class="loja-guardar">${foto(p.image, '', 24)}<span>Assim que você entrar, <strong>${esc(p.name)}</strong> vai para os seus favoritos.</span></div>` : ''}
          <div class="loja-abas" role="tablist">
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
    favPendente = avisoPendente = null;
    pedidoDeTela++;
    $('loja-painel').classList.remove('aberto');
    $('loja-painel').setAttribute('aria-hidden', 'true');
    $('loja-fundo').classList.remove('aberto');
    soltarRolagem();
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
    async avise(f, id) {
      const nome = f['l-anome'].value.trim();
      if (!await registrarAviso(id, { name: nome, contact: f['l-acontato'].value })) return;
      const p = produto(id);
      abrirConvite(`${arteAviso(p)}
        <h2 id="loja-convite-titulo">Tudo certo, ${esc(nome.split(' ')[0])}!</h2>
        <p>Quando <strong>${esc(p.name)}</strong> voltar, a loja fala com você.</p>
        <button class="loja-btn" data-acao="fecharConvite">Continuar vendo as peças</button>`);
    },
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
    guardarFavoritos(d.favorites || []);
    const guardar = favPendente;
    const aviso = avisoPendente;
    favPendente = avisoPendente = null;
    if (guardar && !favoritos.includes(guardar)) favoritar(guardar);
    if (aviso) { fechar(); return meAvise(aviso); }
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
      await ENVIOS[form.dataset.form](form.elements, form.dataset.id);
    } catch (e) {
      if (e.codigo === 'mudou') {
        Object.assign(precosNovos, e.precos);
        carrinho = carrinho.filter(i => !e.indisponiveis.includes(i.id));
        allProducts.forEach(p => {
          if (e.indisponiveis.includes(p.id)) p.unavailable = true;
          if (e.estoques && p.id in e.estoques) p.stock = e.estoques[p.id];
        });
        caberNoEstoque();
        renderProducts();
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
    favoritos: () => conta ? abrir('favoritos') : convidar(),
    fecharConvite,
    criarConta: () => { esconderConvite(); abrir('entrar', { depois: 'favoritos', nova: true }); },
    jaTenho: () => { esconderConvite(); abrir('entrar', { depois: 'favoritos' }); },
    avise: b => meAvise(b.dataset.id),
    entrarAviso: () => { esconderConvite(); abrir('entrar'); },
    comprar: b => adicionar(b.dataset.id),
    verPeca: b => { fechar(); openModal(b.dataset.id); },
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
      guardarFavoritos([]);
      guardarAvisos([]);
      // Aparelho pode ser compartilhado: some também com o nome e o telefone.
      rascunho = {};
      gravar('dl_rascunho', null);
      abrir('entrar');
    },
  };

  function mudar(id, quanto) {
    const i = carrinho.find(x => x.id === id);
    if (!i) return;
    i.qtd = Math.min(limite(produto(id)), i.qtd + quanto);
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
      <div class="loja-convite" id="loja-convite" role="dialog" aria-modal="true" aria-labelledby="loja-convite-titulo" aria-hidden="true"></div>
      <div class="loja-aviso" id="loja-aviso" role="status"></div>`);
    document.addEventListener('click', e => {
      const b = e.target.closest('[data-acao]');
      if (b && ACOES[b.dataset.acao]) { e.preventDefault(); ACOES[b.dataset.acao](b); }
    });
    $('loja-convite').addEventListener('click', e => { if (e.target.id === 'loja-convite') fecharConvite(); });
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
    $('loja-convite').addEventListener('input', () => {
      const erro = $('loja-convite').querySelector('.loja-erro');
      if (erro && !ocupado) erro.innerHTML = '';
    });
    document.addEventListener('keydown', e => {
      const convite = $('loja-convite').classList.contains('aberto');
      if (!tela && !convite) return;
      if (e.key === 'Escape') { e.stopPropagation(); convite ? fecharConvite() : fechar(); }
      if (e.key === 'Tab') {
        const f = [...$(convite ? 'loja-convite' : 'loja-painel').querySelectorAll('button, a[href], input, textarea')].filter(x => !x.disabled && x.offsetParent);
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
    abrir, catalogoPronto, coracao, favoritar,
    aberta: () => !!tela || $('loja-convite').classList.contains('aberto'),
    meAvise, preco,
    botao: (p, classe) => p.unavailable
      ? `<button class="loja-add loja-avise ${classe} ${avisos.includes(p.id) ? 'feito' : ''}" data-avise="${esc(p.id)}"
        onclick="event.stopPropagation();Loja.meAvise('${esc(p.id)}')">${rotuloAviso(avisos.includes(p.id))}</button>`
      : `<button class="loja-add ${classe}" aria-label="Adicionar ${esc(p.name)} ao carrinho"
      onclick="event.stopPropagation();Loja.adicionar('${esc(p.id)}')">🛍️ <span>Adicionar</span></button>`,
    adicionar,
  };
})();
