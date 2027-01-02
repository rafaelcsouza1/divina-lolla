/* Página Pedidos do painel. Usa esc() e showToast() de index.html.
 * Não atualiza sozinha de propósito: consultas repetidas manteriam o banco
 * gratuito acordado e gastariam a cota do mês. */
(() => {
  const $ = id => document.getElementById(id);
  const reais = c => c == null ? 'a combinar' : (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const quando = iso => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
  const fone = t => t.replace(/^(\d\d)(\d{4,5})(\d{4})$/, '($1) $2-$3');
  const selo = o => `<span class="order-status s-${o.status}">${esc(o.statusLabel)}</span>`;

  let status = '', busca = '', lista = [], ultima = {}, vez = 0;

  async function api(url, method = 'GET', body) {
    const res = await fetch(url, {
      method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body),
    });
    const d = await res.json().catch(() => ({}));
    if (!d.ok) throw new Error(d.error || 'Não foi possível carregar. Tente de novo.');
    return d;
  }

  async function carregar(mais) {
    const minha = ++vez;
    if (!mais) $('orders-list').innerHTML = '<div class="order-empty">Carregando...</div>';
    const q = new URLSearchParams({ status, q: busca });
    if (mais) q.set('before', lista[lista.length - 1].number);
    try {
      const d = await api('/api/orders?' + q);
      if (minha !== vez) return;
      lista = mais ? lista.concat(d.orders) : d.orders;
      ultima = d;
      desenhar();
    } catch (e) {
      if (minha === vez) $('orders-list').innerHTML = `<div class="order-empty">${esc(e.message)}</div>`;
    }
  }

  function desenhar() {
    const soma = Object.values(ultima.counts).reduce((a, b) => a + b, 0);
    $('order-filters').innerHTML = [['', 'Todos', soma], ...ultima.statuses.map(([k, v]) => [k, v, ultima.counts[k]])]
      .map(([k, v, n]) => `<button data-status="${k}" aria-pressed="${k === status}">${esc(v)} (${n})</button>`).join('');
    $('orders-list').innerHTML = lista.length
      ? lista.map(o => `
        <button class="order-row" data-numero="${o.number}">
          <strong>#${o.number}</strong>
          <span class="name">${esc(o.name)}<small>${quando(o.createdAt)} · ${o.pieces} peça${o.pieces !== 1 ? 's' : ''}</small></span>
          ${selo(o)}
          <span class="total">${reais(o.totalCents)}</span>
        </button>`).join('') + (ultima.more ? '<button class="btn btn-secondary" id="btn-orders-more">Carregar mais</button>' : '')
      : `<div class="order-empty">${busca || status ? 'Nenhum pedido encontrado.' : 'Nenhum pedido ainda. Eles aparecem aqui assim que alguém comprar no site.'}</div>`;
  }

  function mostrar(o) {
    const texto = `Olá, ${o.name.split(' ')[0]}! Sobre o seu pedido #${o.number} na Divina Lolla: `;
    $('order-title').textContent = `Pedido #${o.number}`;
    $('order-body').innerHTML = `
      <strong>${esc(o.name)}</strong>
      <small>${fone(o.phone)} · ${quando(o.createdAt)} · ${o.account ? 'com conta (' + esc(o.account.email || fone(o.account.phone)) + ')' : 'sem conta'}</small>
      <a class="btn whats" target="_blank" rel="noopener" href="https://wa.me/55${o.phone}?text=${encodeURIComponent(texto)}">Chamar no WhatsApp</a>
      <h3>Status</h3>
      <div class="choices">${ultima.statuses.map(([k, v]) =>
        `<button class="btn btn-secondary btn-sm" data-novo="${k}" data-numero="${o.number}" aria-pressed="${k === o.status}">${esc(v)}</button>`).join('')}</div>
      <h3>Peças</h3>
      ${o.items.map(i => `<div class="item">${i.image ? `<img src="${esc(mini(i.image))}" alt="" onerror="this.remove()">` : ''}
        <div>${esc(i.name)}<small>${i.code ? esc(i.code) + ' · ' : ''}${i.quantity} × ${reais(i.priceCents)}</small></div>
        <b>${i.priceCents == null ? '' : reais(i.priceCents * i.quantity)}</b></div>`).join('')}
      <div class="sum"><span>Total das peças</span><span>${reais(o.totalCents)}</span></div>
      ${o.notes ? `<h3>Observações</h3><div class="notes">${esc(o.notes)}</div>` : ''}
      <h3>Histórico</h3>
      <ul>${o.events.map(e => `<li><span>${esc(e.statusLabel)}</span><span>${quando(e.at)}</span></li>`).join('')}</ul>`;
    $('order-modal').classList.add('open');
  }

  $('orders-list').addEventListener('click', async e => {
    if (e.target.id === 'btn-orders-more') { e.target.disabled = true; return carregar(true); }
    const linha = e.target.closest('[data-numero]');
    if (!linha) return;
    try { mostrar((await api('/api/orders/' + linha.dataset.numero)).order); }
    catch (err) { showToast(err.message, 'error'); }
  });

  $('order-body').addEventListener('click', async e => {
    const b = e.target.closest('[data-novo]');
    if (!b || b.getAttribute('aria-pressed') === 'true') return;
    if (b.dataset.novo === 'cancelado' && !confirm(`Cancelar o pedido #${b.dataset.numero}? O cliente verá o pedido como cancelado.`)) return;
    const todos = $('order-body').querySelectorAll('[data-novo]');
    todos.forEach(x => { x.disabled = true; });
    try {
      const { order, aviso } = await api(`/api/orders/${b.dataset.numero}/status`, 'PUT', { status: b.dataset.novo });
      mostrar(order);
      showToast(aviso || 'Status atualizado: ' + order.statusLabel, aviso ? 'error' : 'success');
      await loadData();   // o estoque pode ter mudado
      carregar();
    } catch (err) {
      showToast(err.message, 'error');
      todos.forEach(x => { x.disabled = false; });
    }
  });

  $('order-filters').addEventListener('click', e => {
    const b = e.target.closest('[data-status]');
    if (b) { status = b.dataset.status; carregar(); }
  });

  let espera;
  $('order-search').addEventListener('input', e => {
    clearTimeout(espera);
    espera = setTimeout(() => { busca = e.target.value.trim(); carregar(); }, 400);
  });
  $('btn-orders-refresh').onclick = () => carregar();
  $('order-close').onclick = () => $('order-modal').classList.remove('open');
  document.querySelector('[data-page=orders]').addEventListener('click', () => carregar());

  $('reset-form').addEventListener('submit', async e => {
    e.preventDefault();
    const login = $('reset-login').value.trim();
    if (!login || !confirm(`Gerar uma senha nova para ${login}? A atual deixa de valer.`)) return;
    try {
      const d = await api('/api/customers/reset', 'POST', { login });
      $('reset-result').innerHTML = `Senha provisória de <strong>${esc(d.customer.name)}</strong>: <code>${esc(d.password)}</code><br>Envie para a pessoa e peça para trocar em <em>Conta → Trocar minha senha</em>. Ela não será mostrada de novo.`;
    } catch (err) { $('reset-result').textContent = err.message; }
  });
})();
