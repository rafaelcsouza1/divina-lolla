/* Banco de imagens das categorias.
 *
 * Usado pelo site e pelo painel. Cada desenho é um SVG de 48x48 montado aqui
 * mesmo, então não há arquivo para baixar e as cores acompanham a página.
 *
 *   Icones.svg('colar')            desenho pela chave
 *   Icones.sugerir('Colares', 6)   chaves mais parecidas com o nome
 *   Icones.chave(nome, escolhidos) a escolhida no painel ou, sem ela, a sugerida
 *
 * Para incluir um desenho: uma linha em BANCO, com nome e palavras de busca
 * (minúsculas, sem acento, no singular).
 */
window.Icones = (() => {
  // ── Traços ── t = rosa, o = dourado, b = branco, x = cheio, sem classe = só linha
  const n = v => +v.toFixed(2);
  const cl = k => k ? ` class="ic-${k}"` : '';
  const P = (d, k) => `<path${cl(k)} d="${d}"/>`;
  const C = (x, y, r, k) => `<circle${cl(k)} cx="${n(x)}" cy="${n(y)}" r="${n(r)}"/>`;
  const R = (x, y, w, h, r, k, giro = 0) =>
    `<rect${cl(k)} x="${n(x)}" y="${n(y)}" width="${w}" height="${h}" rx="${r}"${giro ? ` transform="rotate(${n(giro)} ${n(x + w / 2)} ${n(y + h / 2)})"` : ''}/>`;
  const ponto = (cx, cy, rx, ry, g) => [cx + rx * Math.cos(g * Math.PI / 180), cy + ry * Math.sin(g * Math.PI / 180)];
  // Contas ao longo de um arco; "ks" alterna as cores.
  const contas = (cx, cy, rx, ry, de, ate, qtd, r, ks = 'to') => Array.from({ length: qtd }, (_, i) => {
    const volta = Math.abs(ate - de) >= 360 ? qtd : qtd - 1;
    const [x, y] = ponto(cx, cy, rx, ry, de + (ate - de) * i / volta);
    return C(x, y, r, ks[i % ks.length]);
  }).join('');
  // Formas em torno de 0,0, com coordenadas absolutas, para mover e escalar
  // sem engrossar o traço.
  const FORMAS = {
    coracao: 'M0 8C-10 1 -9 -7 -4.5 -7C-2 -7 0 -5 0 -3C0 -5 2 -7 4.5 -7C9 -7 10 1 0 8Z',
    gota: 'M0 -9C-3 -4 -6 -1 -6 3C-6 6.5 -3.3 9 0 9C3.3 9 6 6.5 6 3C6 -1 3 -4 0 -9Z',
    estrela: 'M0 -9L2.6 -3.2L9 -2.6L4.2 1.6L5.6 8L0 4.6L-5.6 8L-4.2 1.6L-9 -2.6L-2.6 -3.2Z',
    brilho: 'M0 -9C1 -2.5 2.5 -1 9 0C2.5 1 1 2.5 0 9C-1 2.5 -2.5 1 -9 0C-2.5 -1 -1 -2.5 0 -9Z',
    lua: 'M3 -9C-4 -8 -8 -4 -8 1C-8 6 -4 9.5 1 9.5C4 9.5 7 8 8.5 5.5C1 6.5 -4 -1 3 -9Z',
    gema: 'M-9 -3L-5 -8L5 -8L9 -3L0 9Z',
  };
  const F = (nome, x, y, s = 1, k = 't') =>
    P(FORMAS[nome].replace(/(-?[\d.]+) (-?[\d.]+)/g, (_, a, b) => `${n(x + a * s)} ${n(y + b * s)}`), k);
  const flor = (x, y, r, petala, k = 't', miolo = 'o', qtd = 5) =>
    contas(x, y, r, r, -90, 270, qtd, petala, k) + C(x, y, petala * .75, miolo);
  const par = f => f(14.5) + f(33.5);
  const gancho = x => P(`M${x - 4.5} 10.5a3.2 3.2 0 1 1 4.5 3V17`);
  const rosto = (x, y, r) => C(x - r * .72, y - r * .72, r * .38, 'o') + C(x + r * .72, y - r * .72, r * .38, 'o')
    + C(x, y, r, 't') + C(x - r * .35, y - r * .1, .55, 'x') + C(x + r * .35, y - r * .1, .55, 'x')
    + P(`M${n(x - r * .28)} ${n(y + r * .32)}q${n(r * .28)} ${n(r * .32)} ${n(r * .56)} 0`);
  const cordao = 'M8 6c0 14 6 23 16 24.5C34 29 40 20 40 6';

  const BANCO = {
    // ── Brincos ──
    'brinco': ['Brinco gota', 'brinco gota pendente', par(x => gancho(x) + F('gota', x, 27, 1.1) + C(x, 31, 2.2, 'o'))],
    'brinco-pedras': ['Brinco de pedras', 'brinco pedra micanga natural conta', par(x => gancho(x) + C(x, 19.5, 2.5, 'o') + C(x, 27, 5, 't') + C(x, 35, 3, 'b') + C(x, 40.3, 2.2, 'o'))],
    'brinco-argola': ['Argola', 'brinco argola argolinha', par(x => gancho(x) + C(x, 28, 8.3, 'o') + C(x, 27, 5.6, 'b') + C(x, 36.8, 2, 't'))],
    'brinco-3d': ['Brinco 3D', 'brinco 3d impresso impressao geometrico', par(x => gancho(x)
      + P(`M${x} 17l8 4.6-8 4.6-8-4.6z`, 'o') + P(`M${x - 8} 21.6l8 4.6v9.6l-8-4.6z`, 't') + P(`M${x + 8} 21.6l-8 4.6v9.6l8-4.6z`, 'b'))],
    'brinco-divertido': ['Brinco divertido', 'brinco divertido urso bicho fofo criativo colorido geek', par(x => gancho(x) + rosto(x, 26.5, 7.2))],
    'brinco-perola': ['Brinco de pérola', 'brinco perola tarraxa ponto', par(x => C(x, 15, 3.4, 'o') + C(x, 27, 8.4, 'b') + P(`M${x - 4.5} 25a5 5 0 0 1 3.5-3.4`))],
    'brinco-flor': ['Brinco de flor', 'brinco flor floral', par(x => gancho(x) + flor(x, 27, 5, 3.5))],
    'piercing': ['Piercing e ear cuff', 'piercing ear cuff orelha fake', P('M17 31C10 22 12 8 25 7c11-.6 15 9 11 17-2.500 5-6 6-7 11-1 7-10 8-12 1', 't') + P('M19 24c-2-7 1-12 6.500-12 5 0 7 5 4.500 9-2 3-6 3-6 7') + C(36.5, 14, 3.4, 'o') + C(36.8, 21, 2.8, 'o') + C(18.500, 37, 2.600, 'o')],
    // ── Pescoço ──
    'colar': ['Colar', 'colar cordao', P(cordao) + F('gota', 24, 36, .82) + C(24, 38, 1.8, 'o') + C(13.4, 22, 1.5, 'o') + C(34.6, 22, 1.5, 'o')],
    'colar-perolas': ['Colar de pérolas', 'colar perola', contas(24, 9, 16.5, 27, 0, 180, 13, 3, 'b') + C(24, 36, 4.6, 'o')],
    'gargantilha': ['Gargantilha', 'gargantilha choker', P('M7 14c4 9 30 9 34 0v8c-4 9-30 9-34 0z', 't') + P('M7 18c4 9 30 9 34 0') + F('coracao', 24, 35, .85, 'o')],
    'corrente': ['Corrente', 'corrente elo cordao', R(3, 18.5, 17, 11, 5.5, 't') + R(28, 18.5, 17, 11, 5.5, 't') + R(7, 22, 9, 4, 2, 'b') + R(32, 22, 9, 4, 2, 'b') + R(15, 21, 18, 6, 3, 'o')],
    'escapulario': ['Escapulário', 'escapulario', P('M16 21C8 14 13 5 24 5s16 9 8 16') + P('M16 21l-3 6M32 21l3 6') + R(6.5, 26, 14, 16, 3, 't') + R(27.5, 26, 14, 16, 3, 'o') + F('coracao', 13.5, 34, .5, 'b') + P('M34.500 30v8M31.500 33h6')],
    'pingente': ['Pingente', 'pingente medalha coracao', P('M10 5l14 9 14-9') + C(24, 16, 3, 'o') + F('coracao', 24, 29, 1.45) + F('brilho', 24, 27.5, .42, 'o')],
    // ── Braço, mão e pé ──
    'pulseira': ['Pulseira de contas', 'pulseira conta micanga braco', contas(24, 24, 15.500, 15.500, -90, 270, 14, 3.45, 'tbo')],
    'pulseira-aco': ['Pulseira de aço', 'pulseira aco inox prata metal', Array.from({ length: 10 }, (_, i) => { const [x, y] = ponto(24, 21, 15, 14.5, 90 + i * 36); return i ? R(x - 4.6, y - 2.6, 9.2, 5.2, 2.6, i % 2 ? 'b' : 't', i * 36) : ''; }).join('') + F('coracao', 24, 37, .8, 'o')],
    'bracelete': ['Bracelete', 'bracelete', P('M15 8C2 16 5 41 24 41S46 16 33 8l-4 5.500c8 6 6 20-5 20s-13-14-5-20z', 't') + C(17, 10.500, 3.6, 'o') + C(31, 10.500, 3.6, 'o') + P('M13 32c5 6 17 6 22 0')],
    'berloque': ['Berloques', 'berloque charm penduricalho', P('M4 9c10 9 30 9 40 0') + P('M12 13.500V21M24 16v10M36 13.500V21') + F('estrela', 12, 27, .72, 'o') + F('coracao', 24, 33, .9) + F('lua', 36, 27, .68, 'b')],
    'tornozeleira': ['Tornozeleira', 'tornozeleira pe tornozelo', P('M20 5v18c0 6-10 8-12.500 13-1.500 4 1 6 5 6H31c4 0 5-2 5-6V5', 't') + P('M20 19c4 4 12 4 16 0') + C(24, 21.6, 1.7, 'o') + C(28, 22.200, 1.7, 'o') + C(32, 21.6, 1.7, 'o') + P('M28 24v2') + F('coracao', 28, 29, .42, 'o')],
    'anel': ['Anel', 'anel aneis solitario', C(24, 31, 12, 'o') + C(24, 31, 8.6, 'b') + F('gema', 24, 13, 1) + P('M15 10h18M20.500 10L24 21l3.500-11')],
    'alianca': ['Alianças', 'alianca casamento noivado compromisso', C(17.500, 28, 12, 'o') + C(17.500, 28, 8.6, 'b') + `<g class="ic-n">${C(30.500, 28, 12) + C(30.500, 28, 8.600)}</g>` + F('gema', 30.500, 10.500, .55)],
    'relogio': ['Relógio', 'relogio smartwatch', P('M17 15l2-11h10l2 11M17 33l2 11h10l2-11', 't') + C(24, 24, 12, 'o') + C(24, 24, 8.500, 'b') + P('M24 19v5l3.500 2')],
    'conjunto': ['Conjunto', 'conjunto kit combo set', P('M11 5c0 12 4 19 13 20.500C33 24 37 17 37 5') + F('coracao', 24, 30.500, .75) + [9, 39].map(x => C(x, 28, 2, 'o') + F('gota', x, 36.500, .62)).join('')],
    // ── Cabelo ──
    'laco': ['Laço de cabelo', 'laco cabelo acessorio', P('M22 26l-8 15 6-1.500 3 4 3-15M26 26l8 15-6-1.500-3 4-1-12', 'o') + P('M22 21C16 11 5 9 5 17v9c0 8 11 6 17-2z', 't') + P('M26 21c6-10 17-12 17-4v9c0 8-11 6-17-2z', 't') + R(20, 17.500, 8, 10, 3, 'o') + P('M11 18l6 3M37 18l-6 3')],
    'presilha': ['Presilha', 'presilha piranha prendedor cabelo grampo', R(4, 25, 40, 7, 3.500, 'b', -24) + R(4, 17, 40, 11, 5.500, 't', -24) + [-13, -4.400, 4.400, 13].map((d, i) => C(24 + d * .914, 22.5 - d * .407, 3, 'ob'[i % 2])).join('') + F('brilho', 38, 36, .55, 'o')],
    'tiara': ['Tiara', 'tiara arco diadema cabelo', P('M7 40C5 17 13 9 24 9s19 8 17 31h-5c1-18-4-25-12-25s-13 7-12 25z', 't') + contas(24, 28, 16, 16.500, 205, 335, 5, 2.700, 'o')],
    'elastico': ['Scrunchie', 'elastico scrunchie xuxinha chuchinha cabelo', contas(24, 24, 13.500, 13.500, 0, 360, 11, 5.200, 't') + `<circle class="ic-t ic-s" cx="24" cy="24" r="13.500"/>` + C(24, 24, 7.200, 'b') + Array.from({ length: 11 }, (_, i) => { const a = ponto(24, 24, 9.500, 9.500, i * 32.7), b = ponto(24, 24, 14, 14, i * 32.7 + 6); return P(`M${n(a[0])} ${n(a[1])}L${n(b[0])} ${n(b[1])}`); }).join('')],
    'coroa': ['Coroa', 'coroa princesa debutante rainha', P('M7 36L5 15l10 9 9-15 9 15 10-9-2 21z', 't') + P('M7 36h34v5H7z', 'o') + C(5, 13, 2.200, 'o') + C(24, 7.500, 2.500, 'o') + C(43, 13, 2.200, 'o') + F('gota', 24, 28, .5, 'b')],
    // ── Fé e energia ──
    'amuleto': ['Olho grego', 'amuleto olho grego protecao sorte talisma energia', C(24, 7.5, 2.600, 'o') + P('M3.500 23C12 9 36 9 44.500 23C36 37 12 37 3.500 23z', 't') + C(24, 23, 9, 'b') + C(24, 23, 5.600, 'o') + C(24, 23, 2.200, 'x') + F('gota', 24, 40, .5, 'o') + C(13.500, 37, 1.700, 'b') + C(34.500, 37, 1.700, 'b')],
    'japamala': ['Japamala', 'japamala mala meditacao yoga terco rosario', contas(24, 18, 14, 13.500, 90, 450, 15, 2.600, 'ott') + C(24, 33, 3, 'o') + P('M21.500 36h5l2 8h-9z', 't') + P('M24 37v7')],
    'cristal': ['Cristais', 'cristal cristais pedra natural energia quartzo ametista', P('M12 22l5 5v13l-5 4-5-5V27z', 'o') + P('M36 20l6 6v13l-5 5-6-4V25z', 'b') + P('M24 4l8 9v24l-8 7-8-7V13z', 't') + P('M16 13l8 4 8-4M24 17v27')],
    'cruz': ['Religioso', 'religioso cruz fe crucifixo santo catolico terco nossa senhora', P('M20 7h8v10h10v8H28v17h-8V25H10v-8h10z', 't') + F('coracao', 24, 21.500, .55, 'o')],
    'signo': ['Lua e estrelas', 'signo zodiaco lua astro celestial mistico', F('lua', 21, 25, 1.700) + F('estrela', 34, 15, .7, 'o') + F('brilho', 38, 30, .5, 'o')],
    'filtro-sonhos': ['Boho', 'boho filtro sonho hippie pena indiano', C(24, 16, 12, 't') + C(24, 16, 8.500, 'b') + P('M24 7.500l6 14.500-13.500-9h15L18 22z') + [[13, 25, 33], [24, 28, 36], [35, 25, 33]].map(([x, a, y]) => P(`M${x} ${a}v5`) + F('gota', x, y + 2, .55, 'o')).join('')],
    // ── Bolsas, celular e outros ──
    'chaveiro': ['Chaveiro', 'chaveiro chave', C(16, 14, 9.500, 'o') + C(16, 14, 6.200, 'b') + P('M22.500 20.500l3.500 4') + C(27.500, 26, 2, 'o') + F('coracao', 32, 35, 1.05)],
    'bolsinha': ['Bolsinha', 'bolsinha bolsa porta moeda niqueleira', P('M12 21C10 8 38 8 36 21') + P('M9 21h30l3 14c1 5-2 7-6 7H12c-4 0-7-2-6-7z', 't') + P('M9 21h30v4H9z', 'o') + C(21.500, 18, 2.400, 'o') + C(26.500, 18, 2.400, 'o') + F('coracao', 24, 33.500, .55, 'b')],
    'necessaire': ['Necessaire', 'necessaire estojo maquiagem', P('M8 17h32l2 20c0 3-2 4-4 4H10c-2 0-4-1-4-4z', 't') + P('M8 17c0-6 4-8 8-8h16c4 0 8 2 8 8z', 'b') + P('M8 17h32') + R(28, 15, 4.500, 11, 2, 'o') + flor(18, 30, 3.200, 2.100, 'b')],
    'bolsa': ['Bolsa', 'bolsa ecobag sacola tote', P('M15 19v-5a9 9 0 0 1 18 0v5') + P('M8 17h32l2 25H6z', 't') + F('brilho', 24, 30, .9, 'o')],
    'marcador': ['Marcador de página', 'marcador pagina livro leitura papelaria', P('M13 4h18v37l-9-7-9 7z', 't') + P('M13 9h18') + F('coracao', 22, 20, .75, 'o') + P('M31 6c6 0 6 4 6 9') + C(37, 17.500, 2.500, 'o') + P('M35 20h4l1.500 11h-7z', 'b')],
    'phone-strap': ['Phone strap', 'phone strap celular telefone cordinha salva smartphone', R(6, 5, 21, 38, 4.500, 't') + R(9.500, 11, 14, 25, 1.500, 'b') + P('M14 8h5') + C(16.500, 39.500, 1, 'x') + contas(28, 24, 12.500, 16, -88, 80, 10, 2.700, 'obt')],
    'oculos': ['Cordinha de óculos', 'oculos cordinha corrente salva', C(14, 20, 8, 't') + C(34, 20, 8, 't') + P('M22 19c1-2 3-2 4 0M6 18L4 14M42 18l2-4') + contas(24, 20, 19, 20, 25, 155, 9, 2, 'ob')],
    'broche': ['Broche', 'broche pin bottom alfinete', P('M7 39L41 9') + C(41, 9, 2.500, 'o') + flor(23, 24, 7.500, 5.200)],
    'lenco': ['Lenço', 'lenco echarpe bandana cachecol', P('M22 25L10 43l5-.500 3 3 9-19z', 't') + P('M27 25l11 17-5 .500-2 3-9-18z', 'o') + P('M24 5C11 5 5 11 7 17c2 6 10 9 17 9s15-3 17-9c2-6-4-12-17-12zM24 11c8 0 11 2 11 5s-5 4-11 4-11-1-11-4 3-5 11-5z', 't') + R(19, 20, 10, 9, 3.500, 'o') + P('M9 12l5 2M39 12l-5 2')],
    'porta-joias': ['Porta-joias', 'porta joia caixa organizador', P('M7 22l4-13h26l4 13z', 'b') + P('M7 22h34v18H7z', 't') + P('M7 31h34') + C(24, 26.500, 1.700, 'o') + C(24, 35.500, 1.700, 'o') + F('brilho', 24, 15.500, .55, 'o')],
    // ── Público, ocasião e temas ──
    'infantil': ['Infantil', 'infantil crianca kids bebe menina', rosto(24, 26, 15.500) + P('M19 9l5 3 5-3v7l-5-3-5 3z', 'o')],
    'masculino': ['Masculino', 'masculino homem men plaquinha', P('M8 4c2 9 8 14 15 16M40 4c-2 9-8 14-15 16') + R(19, 20, 13, 21, 5, 't', -14) + R(17, 20, 13, 21, 5, 'o', 10) + P('M20 30l7 1.200M19.500 34l5 .900')],
    'noiva': ['Noiva e festa', 'noiva festa casamento formatura luxo madrinha', F('gema', 24, 26, 1.900) + P('M7 20.500h34M14.500 11l4 9.500L24 43l5.500-22.500 4-9.500M18.500 20.500L24 11l5.500 9.500') + F('brilho', 40, 9, .5, 'o')],
    'presente': ['Presentes', 'presente lembrancinha gift brinde mae', P('M24 14C20 4 10 5 13 11c1.500 3 6 3 11 3 5 0 9.500 0 11-3 3-6-7-7-11 3z', 'o') + R(9, 22, 30, 20, 2, 't') + R(6, 14, 36, 8, 2, 'b') + P('M21 14h6v28h-6z', 'o')],
    'coracao': ['Coração', 'coracao amor namorado romantico amizade', F('coracao', 24, 25, 2.200) + P('M12 20c0-3 2-5 4.500-5') + F('brilho', 39, 10, .5, 'o')],
    'flor': ['Flores', 'flor floral primavera jardim', P('M24 28v15M24 40c-7 1-10-3-10-7 6 0 9 2 10 7z', 'o') + flor(24, 18, 8, 5.600)],
    'borboleta': ['Borboleta', 'borboleta asa', P('M24 20C18 6 4 6 6 17c1 6 7 8 18 7zM24 20C30 6 44 6 42 17c-1 6-7 8-18 7z', 't') + P('M24 24c-11 0-15 6-12 12s11 3 12-8zM24 24c11 0 15 6 12 12s-11 3-12-8z', 'o') + P('M24 17v18M24 17c-1-4-3-6-5-7M24 17c1-4 3-6 5-7')],
    'concha': ['Praia e verão', 'praia verao concha mar sereia buzio', P('M24 39C12 35 5 27 6 19c1-4 5-5 7-3 1-6 7-8 11-4 4-4 10-2 11 4 2-2 6-1 7 3 1 8-6 16-18 20z', 't') + P('M24 39V14M24 39l-9-21M24 39l9-21') + P('M18 38h12l2 5H16z', 'o')],
    'pet': ['Pet', 'pet cachorro gato animal coleira', P('M24 24c7 0 12 7 11 12-1 6-7 3-11 3s-10 3-11-3c-1-5 4-12 11-12z', 't') + [[9.500, 23, 3.600], [18, 13.500, 4], [30, 13.500, 4], [38.500, 23, 3.600]].map(a => C(...a, 'o')).join('')],
    'natal': ['Natal', 'natal natalino arvore fim ano', P('M24 9l8 11h-4l7 9h-5l8 9H10l8-9h-5l7-9h-4z', 't') + P('M21 38h6v5h-6z', 'b') + F('estrela', 24, 7.500, .55, 'o') + C(21, 26, 1.700, 'o') + C(27, 31, 1.700, 'o') + C(18, 34.500, 1.700, 'o')],
    'novidade': ['Novidades', 'novidade lancamento novo colecao destaque exclusivo', F('brilho', 21, 26, 1.850) + F('brilho', 38, 11, .8, 'o') + F('brilho', 39, 37, .55, 'o')],
    'promocao': ['Promoção', 'promocao oferta desconto outlet sale liquidacao', P('M6 8h18l18 18-17 17L6 25z', 't') + C(14, 16, 2.800, 'b') + P('M21 31l10-6') + C(23, 24.500, 1.900, 'o') + C(29, 31.500, 1.900, 'o')],
    'joia': ['Joia', 'joia semijoia folheado ouro acessorio', F('gema', 24, 26, 1.700) + P('M9 21h30M18 21l6 20 6-20M18 21l-2-8.600M30 21l2-8.600') + F('brilho', 38, 9.500, .55, 'o') + F('brilho', 9, 10, .4, 'o')],
  };
  const PADRAO = 'joia';

  const limpar = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  function sugerir(nome, quantas = 1) {
    // "de", "e", "com" não dizem nada; "3d" diz.
    const palavras = limpar(nome).split(/[^a-z0-9]+/).filter(p => p.length > 2 || p === '3d' || p === 'pe');
    const nota = tags => palavras.reduce((s, p) => s + Math.max(0, ...tags.split(' ').map(t =>
      // A palavra ainda pela metade, enquanto se digita, também conta.
      p === t || p === t + 's' || (t.length > 3 && p.startsWith(t)) ? t.length : p.length > 2 && t.startsWith(p) ? p.length * .9 : 0)), 0);
    const achados = Object.entries(BANCO)
      .map(([k, [, tags]], i) => ({ k, i, v: nota(tags) }))
      .filter(a => a.v).sort((a, b) => b.v - a.v || a.i - b.i).map(a => a.k);
    // Faltando parecidas, completa com as mais comuns da loja.
    return [...new Set([...achados, PADRAO, 'novidade', 'coracao', 'presente', 'flor', 'signo', 'colar', 'brinco', 'pulseira'])]
      .slice(0, quantas);
  }

  const existe = k => Object.prototype.hasOwnProperty.call(BANCO, k);
  const chave = (nome, escolhidos) => {
    const e = escolhidos && Object.prototype.hasOwnProperty.call(escolhidos, nome) ? escolhidos[nome] : '';
    return existe(e) ? e : sugerir(nome)[0];
  };
  const svg = k => `<svg class="ic" viewBox="0 0 48 48" aria-hidden="true" focusable="false">${BANCO[existe(k) ? k : PADRAO][2]}</svg>`;

  // As cores podem ser trocadas onde o desenho aparece: --ic-linha, --ic-rosa...
  const estilo = document.createElement('style');
  estilo.textContent = `
    .ic { display: block; width: 100%; height: 100%; fill: none; stroke: var(--ic-linha, #a8395a); stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
    .ic-t { fill: var(--ic-rosa, #f9cbd8); } .ic-o { fill: var(--ic-ouro, #ecd096); } .ic-b { fill: var(--ic-branco, #fff); }
    .ic-x { fill: var(--ic-linha, #a8395a); } .ic-s { stroke: none; }`;
  document.head.appendChild(estilo);

  return {
    svg, sugerir, chave, existe,
    nome: k => existe(k) ? BANCO[k][0] : '',
    todas: () => Object.keys(BANCO),
    buscar: texto => {
      const ps = limpar(texto).split(/\s+/).filter(Boolean);
      return Object.keys(BANCO).filter(k => ps.every(p => (limpar(BANCO[k][0]) + ' ' + BANCO[k][1]).includes(p)));
    },
  };
})();
