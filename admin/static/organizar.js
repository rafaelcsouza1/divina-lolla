/* Organizar peças: a ordem delas dentro de cada categoria.
 * Usa esc(), mini(), showToast(), loadData(), categoriasOrdenadas() e storeData
 * de index.html. Nada vai para o site até salvar, para várias mudanças virarem
 * uma publicação só; trocar de categoria ou de página salva sozinho. */
window.Organizar = (() => {
  const $ = id => document.getElementById(id);
  const grade = $('org-grid'), barra = $('org-barra');
  let cat = null, ids = [], salvos = [];
  let sel = [];            // escolhidas, na ordem do toque
  let destino = false;     // esperando o toque na peça que fica logo depois
  let salvando = null, arrastada = null;

  const daCategoria = c => storeData.products.filter(p => (p.category || '') === c);
  const mudou = () => ids.join() !== salvos.join();
  const preco = p => {
    let t = String((emPromocao(p) ? p.promoPrice : p.price) || '').replace(/[^\d.,]/g, '');
    if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
    return t === '' || isNaN(t) ? null : +t;
  };
  const reais = p => preco(p) === null ? '' : preco(p).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

  function abrir(c) {
    const cats = categoriasOrdenadas().filter(x => daCategoria(x).length);
    if (daCategoria('').length) cats.push('');
    cat = cats.includes(c) ? c : cats[0];
    $('org-cat').innerHTML = cats.map(x =>
      `<option value="${esc(x)}"${x === cat ? ' selected' : ''}>${esc(x || 'Sem categoria')} (${daCategoria(x).length})</option>`).join('');
    ids = cat === undefined ? [] : daCategoria(cat).map(p => p.id);
    salvos = [...ids];
    sel = [];
    destino = false;
    desenhar();
  }

  function desenhar() {
    const por = new Map(storeData.products.map(p => [p.id, p]));
    ids = ids.filter(id => por.has(id));   // excluída em outra página
    sel = sel.filter(id => por.has(id));
    grade.classList.toggle('destino', destino);
    grade.innerHTML = ids.map((id, i) => {
      const p = por.get(id), n = sel.indexOf(id);
      return `<button type="button" class="org-peca${n < 0 ? '' : ' sel'}${p.unavailable || p.paused ? ' falta' : ''}" data-id="${esc(id)}" draggable="true"
          aria-pressed="${n >= 0}" aria-label="${esc(p.name)}, posição ${i + 1}${n < 0 ? '' : ', escolhida ' + (n + 1)}">
        ${p.image ? `<img src="${esc(mini(p.image))}" alt="" loading="lazy" draggable="false" style="${Enquadre.estilo((p.photoAdjust || {})[p.image])}">` : '<span class="sem-foto">&#128247;</span>'}
        <span class="pos">${n < 0 ? i + 1 : '&#10003; ' + (n + 1)}</span>
        <span class="nome">${esc(p.name)}</span><small>${esc(p.code || '')}${p.subcategory ? ' · ' + esc(p.subcategory) : ''}${p.paused ? ' · pausada' : p.unavailable ? ' · em falta' : reais(p) ? ' · ' + reais(p) : ''}</small>
      </button>`;
    }).join('') || '<div class="order-empty">Nenhuma peça cadastrada ainda.</div>';

    const b = (acao, texto, cor = 'secondary') => `<button type="button" class="btn btn-${cor} btn-sm" data-org="${acao}">${texto}</button>`;
    const n = sel.length, linhas = [];
    if (destino) linhas.push(`<strong>Toque na peça que deve ficar logo depois.</strong>${b('cancelar', 'Cancelar')}`);
    else if (n) linhas.push(`<strong>${n} escolhida${n > 1 ? 's' : ''}</strong>
      ${b('comeco', '&uarr; Pôr no começo', 'primary')}${n < ids.length ? b('antes', 'Pôr antes de...') : ''}${b('fim', '&darr; Pôr no fim')}${b('limpar', 'Limpar')}${cat ? seletorSub() : ''}`);
    if (mudou()) linhas.push(`<strong>A ordem mudou.</strong>${b('desfazer', 'Desfazer')}${b('salvar', 'Salvar ordem', 'primary')}`);
    barra.hidden = !linhas.length;
    barra.innerHTML = linhas.map(l => `<div>${l}</div>`).join('');
  }

  const seletorSub = () => `<select id="org-sub" aria-label="Pôr na subcategoria">
      <option value="">Pôr na subcategoria...</option>
      ${((storeData.subcategories || {})[cat] || []).map(s => `<option value="s${esc(s)}">${esc(s)}</option>`).join('')}
      <option value="s">Nenhuma</option><option value="n">+ Criar ou editar...</option></select>`;

  // As escolhidas vão para a subcategoria; a ordem pendente é salva antes.
  async function porNaSub(valor) {
    if (valor === 'n') return Subcategorias.abrir(cat, desenhar);
    const quais = sel, c = cat;
    if (!await salvar()) return;
    grade.classList.add('salvando');
    try {
      const res = await fetch('/api/products/subcategory', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category: c, ids: quais, name: valor.slice(1) }),
      });
      const d = await res.json().catch(() => ({}));
      if (!d.ok) throw new Error(d.error || 'Não deu para salvar. Tente de novo.');
      await loadData();
      abrir(c);
      showToast(d.aviso || 'Peças organizadas!', d.aviso ? 'error' : 'success');
    } catch (err) { showToast(err.message, 'error'); }
    finally { grade.classList.remove('salvando'); }
  }

  // Leva as escolhidas, juntas e na ordem do toque, para antes de uma peça.
  function mover(quais, antesDe) {
    const resto = ids.filter(id => !quais.includes(id));
    const i = antesDe ? resto.indexOf(antesDe) : resto.length;
    resto.splice(i, 0, ...quais);
    ids = resto;
    sel = [];
    destino = false;
    desenhar();
  }

  function ordenarPor(modo) {
    const p = id => storeData.products.find(x => x.id === id);
    const codigo = id => +String(p(id).code || '').replace(/\D/g, '');
    const porPreco = sinal => (a, b) => {
      const x = preco(p(a)), y = preco(p(b));
      return x === null || y === null ? (x === null) - (y === null) : sinal * (x - y); // sem preço no fim
    };
    ids = [...ids].sort({
      novas: (a, b) => codigo(b) - codigo(a),
      nome: (a, b) => p(a).name.localeCompare(p(b).name, 'pt-BR', { numeric: true }),
      menor: porPreco(1),
      maior: porPreco(-1),
      falta: (a, b) => !!(p(a).unavailable || p(a).paused) - !!(p(b).unavailable || p(b).paused),
    }[modo]);
    sel = [];
    destino = false;
    desenhar();
  }

  // Devolve false se não deu para salvar; a ordem continua na tela.
  function salvar() {
    if (salvando) return salvando;
    if (!mudou()) return Promise.resolve(true);
    grade.classList.add('salvando');
    salvando = (async () => {
      try {
        const res = await fetch('/api/products/order', {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ category: cat, order: ids }),
        });
        const d = await res.json().catch(() => ({}));
        if (!d.ok) throw new Error(d.error || 'Não deu para salvar a ordem. Tente de novo.');
        salvos = [...ids];
        await loadData();
        abrir(cat);
        showToast(d.aviso || 'Ordem das peças salva!', d.aviso ? 'error' : 'success');
        return true;
      } catch (err) {
        showToast(err.message, 'error');
        return false;
      } finally {
        salvando = null;
        grade.classList.remove('salvando');
      }
    })();
    return salvando;
  }

  grade.addEventListener('click', e => {
    const b = e.target.closest('.org-peca');
    if (!b) return;
    const id = b.dataset.id;
    if (destino) { if (!sel.includes(id)) mover(sel, id); return; }
    sel = sel.includes(id) ? sel.filter(x => x !== id) : [...sel, id];
    desenhar();
    grade.querySelector(`[data-id="${CSS.escape(id)}"]`).focus({ preventScroll: true });
  });

  barra.addEventListener('click', e => {
    const b = e.target.closest('[data-org]');
    if (!b) return;
    const acao = b.dataset.org;
    if (acao === 'salvar') return salvar();
    if (acao === 'comeco') return mover(sel, ids.find(id => !sel.includes(id)));
    if (acao === 'fim') return mover(sel, null);
    if (acao === 'antes') destino = true;
    if (acao === 'cancelar') destino = false;
    if (acao === 'limpar') sel = [];
    if (acao === 'desfazer') { ids = [...salvos]; sel = []; destino = false; }
    desenhar();
  });

  barra.addEventListener('change', e => {
    if (e.target.id !== 'org-sub' || !e.target.value) return;
    const v = e.target.value;
    e.target.value = '';
    porNaSub(v);
  });

  // Arrastar uma escolhida leva todas; arrastar outra leva só ela.
  const limparAlvo = () => grade.querySelectorAll('.alvo').forEach(x => x.classList.remove('alvo'));
  grade.addEventListener('dragstart', e => {
    const b = e.target.closest('.org-peca');
    if (!b) return;
    arrastada = b.dataset.id;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', arrastada);
  });
  grade.addEventListener('dragover', e => {
    if (!arrastada) return;
    e.preventDefault();
    limparAlvo();
    const b = e.target.closest('.org-peca');
    if (b) b.classList.add('alvo');
  });
  grade.addEventListener('drop', e => {
    if (!arrastada) return;
    e.preventDefault();
    const quais = sel.includes(arrastada) ? sel : [arrastada];
    const b = e.target.closest('.org-peca');
    arrastada = null;
    if (b && quais.includes(b.dataset.id)) limparAlvo();
    else mover(quais, b && b.dataset.id);
  });
  grade.addEventListener('dragend', () => { arrastada = null; limparAlvo(); });

  $('org-rapido').onchange = e => { if (e.target.value) ordenarPor(e.target.value); e.target.value = ''; };
  $('org-cat').onchange = async e => {
    const nova = e.target.value;
    if (await salvar()) abrir(nova); else e.target.value = cat;
  };

  document.querySelectorAll('.nav-item[data-page]').forEach(n => n.addEventListener('click', async () => {
    const aqui = n.dataset.page === 'organize';
    if (!mudou() && aqui) abrir(cat);
    else if (!aqui) await salvar();
  }));
  window.addEventListener('beforeunload', e => { if (mudou()) e.preventDefault(); });

  return {
    salvar,
    // Atalho da página Categorias.
    async categoria(c) {
      document.querySelector('.nav-item[data-page="organize"]').click();
      if (await salvar()) abrir(c);
    },
  };
})();
