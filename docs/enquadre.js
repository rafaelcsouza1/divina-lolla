/* Enquadramento das fotos, usado pelo site e pelo painel.
 *
 * O ajuste feito em "Ajustar" é [zoom, x, y]: 1 mostra a foto inteira no
 * quadro, e x e y deslocam em frações dele. Pode vir ainda a cor do fundo da
 * foto, para completar o quadro sem emenda. A foto original não muda, então dá
 * para refazer quando quiser, e o detalhe da peça continua mostrando ela toda.
 * Vale para quadros quadrados. */
window.Enquadre = {
  estilo(a, raio = 0) {
    if (!a) return '';
    const [s, x, y, cor = '#fff'] = a;
    // O quadro visto de dentro da foto: corta o que passar dele, para uma foto
    // ampliada não invadir a do lado no cartão que desliza.
    const corte = [(-0.5 - y) / s + 0.5, 0.5 - (0.5 - x) / s, 0.5 - (0.5 - y) / s, (-0.5 - x) / s + 0.5]
      .map(n => (n * 100).toFixed(2) + '%').join(' ');
    return `object-fit:contain;translate:${(x * 100).toFixed(2)}% ${(y * 100).toFixed(2)}%;scale:${s};`
      + `background:${cor};box-shadow:0 0 0 999px ${cor};clip-path:inset(${corte}${raio ? ` round ${(raio / s).toFixed(1)}px` : ''})`;
  },

  /* Acha a peça numa foto de fundo liso e claro e devolve o ajuste que a mostra
   * inteira e no centro, tirando só a sobra de fundo. Foto com cenário aparece
   * inteira, com a cor das bordas dela no que faltar do quadro. Recebe uma
   * imagem já carregada. */
  auto(img) {
    const L = 240, maior = Math.max(img.naturalWidth, img.naturalHeight);
    const w = Math.round(img.naturalWidth / maior * L), h = Math.round(img.naturalHeight / maior * L);
    const tela = document.createElement('canvas');
    tela.width = w; tela.height = h;
    const c = tela.getContext('2d', { willReadFrequently: true });
    c.fillStyle = '#fff';
    c.fillRect(0, 0, w, h);
    c.drawImage(img, 0, 0, w, h);
    const d = c.getImageData(0, 0, w, h).data;
    const px = (x, y) => { const i = (y * w + x) * 4; return [d[i], d[i + 1], d[i + 2]]; };

    const borda = [];
    for (let x = 0; x < w; x++) borda.push(px(x, 0), px(x, h - 1));
    for (let y = 0; y < h; y++) borda.push(px(0, y), px(w - 1, y));
    const fundo = [0, 1, 2].map(k => borda.map(p => p[k]).sort((a, b) => a - b)[borda.length >> 1]);
    const hex = cor => '#' + cor.map(n => Math.round(n).toString(16).padStart(2, '0')).join('');
    // Média das duas bordas que ficam ao lado das sobras.
    const lados = [];
    if (h >= w) for (let y = 0; y < h; y++) lados.push(px(0, y), px(w - 1, y));
    else for (let x = 0; x < w; x++) lados.push(px(x, 0), px(x, h - 1));
    const inteira = [1, 0, 0, hex([0, 1, 2].map(k => lados.reduce((t, p) => t + p[k], 0) / lados.length))];
    const longe = p => Math.max(...p.map((v, k) => Math.abs(v - fundo[k])));
    if (Math.min(...fundo) < 205 || borda.filter(p => longe(p) < 26).length < borda.length * 0.8) return inteira;

    // Linhas e colunas com pelo menos dois pontos que não são fundo.
    const cols = Array(w).fill(0), lins = Array(h).fill(0);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (longe(px(x, y)) > 34) { cols[x]++; lins[y]++; }
    const faixa = v => [v.findIndex(n => n > 1), v.length - 1 - [...v].reverse().findIndex(n => n > 1)];
    if (!cols.some(n => n > 1) || !lins.some(n => n > 1)) return inteira;

    // Peça que sai pela borda da foto encosta na borda do quadro; as outras
    // ficam no centro, com respiro em volta.
    const eixo = (v, tam) => {
      const [ini, fim] = faixa(v), a = ini <= 2, b = fim >= tam - 3;
      return { a, b, de: (ini - tam / 2) / L, ate: (fim + 1 - tam / 2) / L, cabe: a && b ? 1 : a || b ? 0.94 : 0.88 };
    };
    const ex = eixo(cols, w), ey = eixo(lins, h);
    const cheio = L / Math.min(w, h);   // não aumenta demais peça pequena
    const s = Math.max(1, Math.min(...[ex, ey].map(e => e.cabe / (e.ate - e.de)), cheio * 1.35));
    const desloca = e => e.a && !e.b ? -0.5 - e.de * s : e.b && !e.a ? 0.5 - e.ate * s : -(e.de + e.ate) / 2 * s;
    return [...[s, desloca(ex), desloca(ey)].map(n => Math.round(n * 1000) / 1000),
      hex(fundo)];
  },
};
