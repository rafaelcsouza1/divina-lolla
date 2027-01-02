/* Subcategorias de uma categoria: criar, renomear, ordenar e excluir.
 * Usa esc(), showToast(), storeData e gravarCategorias() de index.html. */
window.Subcategorias = (() => {
  const $ = id => document.getElementById(id);
  let cat = null, subs = [], depois = null;   // subs: { from, name }

  function desenhar() {
    $('subs-lista').innerHTML = subs.map((s, i) => `<div class="subs-linha">
      <input type="text" maxlength="60" value="${esc(s.name)}" data-i="${i}" aria-label="Nome da subcategoria ${i + 1}">
      <button type="button" class="btn btn-secondary btn-sm" data-sub="sobe" data-i="${i}" aria-label="Subir" ${i ? '' : 'disabled'}>&uarr;</button>
      <button type="button" class="btn btn-secondary btn-sm" data-sub="desce" data-i="${i}" aria-label="Descer" ${i < subs.length - 1 ? '' : 'disabled'}>&darr;</button>
      <button type="button" class="btn btn-danger btn-sm" data-sub="tira" data-i="${i}" aria-label="Excluir ${esc(s.name)}">&#128465;</button></div>`).join('')
      || '<p class="field-hint">Nenhuma ainda.</p>';
  }

  function abrir(categoria, aoSalvar) {
    cat = categoria;
    depois = aoSalvar;
    subs = ((storeData.subcategories || {})[cat] || []).map(n => ({ from: n, name: n }));
    $('subs-title').textContent = 'Subcategorias de ' + cat;
    $('subs-nome').value = '';
    desenhar();
    $('subs-modal').classList.add('open');
  }

  function acrescentar() {
    const nome = $('subs-nome').value.trim();
    if (!nome) return;
    subs.push({ name: nome });
    $('subs-nome').value = '';
    desenhar();
  }

  $('subs-lista').addEventListener('input', e => { subs[e.target.dataset.i].name = e.target.value; });
  $('subs-lista').addEventListener('click', e => {
    const b = e.target.closest('[data-sub]');
    if (!b) return;
    const i = +b.dataset.i, acao = b.dataset.sub;
    if (acao === 'tira') {
      const n = storeData.products.filter(p => p.category === cat && p.subcategory && p.subcategory === subs[i].from).length;
      if (n && !confirm(`${n} peça${n > 1 ? 's ficam' : ' fica'} sem subcategoria. Excluir mesmo assim?`)) return;
      subs.splice(i, 1);
    } else {
      const j = i + (acao === 'sobe' ? -1 : 1);
      [subs[i], subs[j]] = [subs[j], subs[i]];
    }
    desenhar();
  });
  $('subs-form').addEventListener('submit', e => { e.preventDefault(); acrescentar(); });
  $('subs-close').onclick = () => $('subs-modal').classList.remove('open');
  $('subs-salvar').onclick = async () => {
    acrescentar();   // nome digitado sem tocar em Adicionar também conta
    const b = $('subs-salvar');
    b.disabled = true;
    try {
      if (!await gravarCategorias('Subcategorias salvas!', '/api/categories/subs', 'PUT', { category: cat, subs })) return;
      $('subs-modal').classList.remove('open');
      if (depois) depois();
    } finally { b.disabled = false; }
  };
  return { abrir };
})();
