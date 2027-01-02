/* Lista de espera: quem pediu "me avise quando voltar".
 * Usa esc(), showToast(), storeData e trocarSituacao() de index.html.
 * Como Pedidos, só consulta o banco quando a página é aberta. */
window.Espera = (() => {
  const $ = id => document.getElementById(id);
  const fone = t => t.replace(/^(\d\d)(\d{4,5})(\d{4})$/, '($1) $2-$3');
  const dia = iso => new Date(iso).toLocaleDateString('pt-BR');
  let lista = [];

  async function api(url, corpo) {
    const res = await fetch(url, corpo && {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo),
    });
    const d = await res.json().catch(() => ({}));
    if (!d.ok) throw new Error(d.error || 'Não foi possível carregar. Tente de novo.');
    return d;
  }

  const buscar = async () => (await api('/api/restock')).requests;

  async function carregar() {
    $('waitlist').innerHTML = '<div class="order-empty">Carregando...</div>';
    try { lista = await buscar(); desenhar(); }
    catch (e) { $('waitlist').innerHTML = `<div class="order-empty">${esc(e.message)}</div>`; }
  }

  function pessoa(r, p) {
    const nome = r.name.split(' ')[0], peca = p ? p.name : r.productName;
    const texto = p && !p.unavailable && !p.paused
      ? `Olá, ${nome}! A peça ${peca} voltou na Divina Lolla. Quer que eu separe uma para você?`
      : `Olá, ${nome}! Aqui é da Divina Lolla, sobre a peça ${peca} que você quer.`;
    return `<div class="espera-pessoa${r.feito ? ' feito' : ''}">
      <div><strong>${esc(r.name)}</strong>
        <span class="contato">${esc(r.phone ? fone(r.phone) : r.email)}</span>
        ${r.phone && r.email ? `<span class="contato">${esc(r.email)}</span>` : ''}
        <small>pediu em ${dia(r.createdAt)}${r.account ? ' · tem conta' : ''}</small></div>
      ${r.phone ? `<a class="btn btn-sm whats" target="_blank" rel="noopener" href="https://wa.me/55${r.phone}?text=${encodeURIComponent(texto)}">WhatsApp</a>` : ''}
      ${r.email ? `<a class="btn btn-secondary btn-sm" href="mailto:${encodeURIComponent(r.email)}?subject=${encodeURIComponent(peca + ' - Divina Lolla')}&body=${encodeURIComponent(texto)}">E-mail</a>` : ''}
      <button class="btn btn-secondary btn-sm" data-avisado="${r.id}">${r.feito ? 'Desfazer' : 'Já avisei'}</button>
    </div>`;
  }

  function desenhar() {
    const grupos = new Map();
    lista.forEach(r => grupos.set(r.productId, [...(grupos.get(r.productId) || []), r]));
    const peca = id => storeData.products.find(p => p.id === id);
    const voltou = id => { const p = peca(id); return !!p && !p.unavailable && !p.paused; };
    // Primeiro as que já voltaram, que dá para avisar agora; depois, as mais desejadas.
    const ordem = [...grupos].sort((a, b) => voltou(b[0]) - voltou(a[0]) || b[1].length - a[1].length);
    $('waitlist').innerHTML = ordem.map(([id, rs]) => {
      const p = peca(id), n = rs.length;
      const estado = !p ? '<span class="disp nao">Saiu do catálogo</span>'
        : p.unavailable || p.paused ? `<button class="btn btn-primary btn-sm" data-voltar="${esc(id)}">Marcar que voltou</button>`
        : '<span class="disp">Voltou: já pode avisar</span>';
      return `<section class="espera"><div class="espera-peca">
          ${p && p.image ? `<img src="${esc(mini(p.image))}" alt="">` : ''}
          <div><strong>${esc(p ? p.name : rs[0].productName)}</strong>
            <small>${p && p.code ? esc(p.code) + ' · ' : ''}${n} pessoa${n > 1 ? 's' : ''} esperando</small></div>
          ${estado}</div>${rs.map(r => pessoa(r, p)).join('')}</section>`;
    }).join('') || '<div class="order-empty">Ninguém na lista de espera. Quando alguém tocar em "Me avise quando voltar" no site, aparece aqui.</div>';
  }

  $('waitlist').addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b) return;
    b.disabled = true;
    try {
      if (b.dataset.voltar) {
        await trocarSituacao(b.dataset.voltar, 'venda');
      } else {
        const r = lista.find(x => x.id === +b.dataset.avisado);
        await api('/api/restock/' + r.id, { notified: !r.feito });
        r.feito = !r.feito;
      }
      desenhar();
    } catch (err) { showToast(err.message, 'error'); b.disabled = false; }
  });

  $('btn-waitlist-refresh').onclick = carregar;
  document.querySelector('[data-page=waitlist]').addEventListener('click', carregar);

  // Ao voltar a vender uma peça, lembra quem estava esperando.
  async function lembrar(id) {
    try {
      const n = (await buscar()).filter(r => r.productId === id).length;
      if (n) showToast(`${n} pessoa${n > 1 ? 's esperam' : ' espera'} por esta peça. Veja em Lista de espera.`, 'success');
    } catch { /* painel sem banco: a peça já foi salva */ }
  }
  return { lembrar };
})();
