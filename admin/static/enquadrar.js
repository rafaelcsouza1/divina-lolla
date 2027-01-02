/* Ajustar a foto: arrastar e dar zoom dentro do quadro do site.
 * Enquadrar.abrir(url, ajuste, aoTerminar) devolve o ajuste novo. O desenho e a
 * sugestão automática são de docs/enquadre.js. */
window.Enquadrar = (() => {
  const $ = id => document.getElementById(id);
  const quadro = $('enq-quadro'), img = $('enq-img'), zoom = $('enq-zoom');
  let a = [1, 0, 0], cor = [], sugerido = null, terminar = null;
  const dedos = new Map();

  const entre = (n, min, max) => Math.min(max, Math.max(min, n));
  function aplicar(s, x, y) {
    s = entre(s, 1, 4);
    // Deixa passar um pouco da borda, mas nunca a foto sumir do quadro.
    const folga = (s - 1) / 2 + 0.35;
    a = [s, entre(x, -folga, folga), entre(y, -folga, folga)].map(n => Math.round(n * 1000) / 1000);
    a.push(...cor);
    img.style.cssText = Enquadre.estilo(a);
    zoom.value = a[0];
  }
  // O centro do quadro continua no mesmo ponto da foto.
  const ampliar = s => { s = entre(s, 1, 4); aplicar(s, a[1] * s / a[0], a[2] * s / a[0]); };

  function abrir(url, ajuste, aoTerminar) {
    terminar = null;
    img.style.cssText = 'visibility:hidden';
    img.onload = () => {
      sugerido = Enquadre.auto(img);
      cor = (ajuste || sugerido).slice(3);
      terminar = aoTerminar;
      aplicar(...(ajuste || sugerido));
      quadro.focus({ preventScroll: true });
    };
    img.onerror = () => { fechar(); showToast('Não deu para abrir esta foto.', 'error'); };
    img.src = '';
    img.src = url;
    dedos.clear();
    $('enq-modal').classList.add('open');
  }
  const fechar = () => $('enq-modal').classList.remove('open');

  quadro.addEventListener('pointerdown', e => {
    quadro.setPointerCapture(e.pointerId);
    dedos.set(e.pointerId, [e.clientX, e.clientY]);
  });
  quadro.addEventListener('pointermove', e => {
    const antes = dedos.get(e.pointerId);
    if (!antes) return;
    const agora = [e.clientX, e.clientY], lado = quadro.clientWidth;
    if (dedos.size === 2) {
      const outro = [...dedos].find(([id]) => id !== e.pointerId)[1];
      const dist = p => Math.hypot(p[0] - outro[0], p[1] - outro[1]) || 1;
      ampliar(a[0] * dist(agora) / dist(antes));
    }
    const n = dedos.size;   // com dois dedos, o meio anda metade
    aplicar(a[0], a[1] + (agora[0] - antes[0]) / lado / n, a[2] + (agora[1] - antes[1]) / lado / n);
    dedos.set(e.pointerId, agora);
  });
  ['pointerup', 'pointercancel'].forEach(t => quadro.addEventListener(t, e => dedos.delete(e.pointerId)));
  quadro.addEventListener('wheel', e => { e.preventDefault(); ampliar(a[0] * (e.deltaY < 0 ? 1.06 : 1 / 1.06)); }, { passive: false });
  quadro.addEventListener('keydown', e => {
    const passo = { ArrowLeft: [-0.02, 0], ArrowRight: [0.02, 0], ArrowUp: [0, -0.02], ArrowDown: [0, 0.02] }[e.key];
    if (!passo) return;
    e.preventDefault();
    aplicar(a[0], a[1] + passo[0], a[2] + passo[1]);
  });
  zoom.oninput = () => ampliar(+zoom.value);

  $('enq-modal').addEventListener('click', e => {
    const b = e.target.closest('[data-enq]');
    if (!b) return;
    const acao = b.dataset.enq;
    if (acao === 'inteira') aplicar(1, 0, 0);
    if (acao === 'auto') aplicar(...sugerido);
    if (acao === 'cancelar') fechar();
    if (acao === 'pronto' && terminar) {
      fechar();
      terminar(a);
    }
  });
  return { abrir };
})();
