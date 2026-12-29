'use strict';

(() => {
  // Полночь в Краснодаре, независимо от часового пояса телефона.
  const end = Date.parse('2027-01-15T00:00:00+03:00');
  if (Date.now() >= end) return;

  // Рисуем только один повтор веток и огоньков. На каждом кадре
  // браузер меняет лишь прозрачность свечения и положение снега.
  function garland() {
    const tile = document.createElement('canvas');
    tile.width = 960;
    tile.height = 128;
    const ctx = tile.getContext('2d');
    if (!ctx) return null;
    ctx.scale(2, 2);
    ctx.lineCap = 'round';
    const rand = (a, b) => a + Math.random() * (b - a);
    function dot(x, y, radius, color) {
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    }

    // У основания иголки длиннее и расходятся веером, к кончику
    // укорачиваются и прижимаются к побегу.
    function sprig(x, y, angle, length, colors) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(angle);
      const bend = rand(-5, 5);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(length / 2, 0, length, bend);
      ctx.strokeStyle = '#59452c';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      for (let n = 0; n < length * 2; n++) {
        const t = n / (length * 2);
        const u = length * t, v = bend * t * t;
        const a = (n % 2 ? 1 : -1) * rand(.32, 1.26) * (1 - .5 * t) + 2 * t * bend / length;
        const size = rand(8, 16) * (1 - t * .55);
        const dx = Math.cos(a) * size, dy = Math.sin(a) * size;
        ctx.beginPath();
        ctx.moveTo(u, v);
        ctx.quadraticCurveTo(u + dx * .35, v + dy * .66, u + dx, v + dy);
        ctx.quadraticCurveTo(u + dx * .4, v + dy * .45, u, v);
        ctx.fillStyle = colors[Math.floor(Math.random() * colors.length)];
        ctx.fill();
      }
      ctx.restore();
    }

    const pine = [
      ['#042e28', '#0a4639', '#154e42', '#073631'],
      ['#0b503c', '#297259', '#22644b', '#418463', '#4b856c'],
      ['#2e7356', '#478365', '#629776', '#83ad89', '#a8c6a9'],
    ];
    for (let row = 0; row < pine.length; row++) {
      for (let i = -4; i < 36; i++) {
        const x = i * 15 + rand(-4, 4);
        const angle = rand(.32, .62) + .2 * Math.cos(x * Math.PI / 120);
        const y = rand(-2, 4) - row * 3;
        sprig(x, y, i % 2 ? angle : Math.PI - angle, rand(33, 47) - row * 3, pine[row]);
      }
    }

    function ball(x, angle) {
      ctx.save();
      ctx.translate(x, 43);
      ctx.fillStyle = '#edbe74';
      ctx.fillRect(-.65, -20, 1.3, 10);
      ctx.fillRect(-3.3, -14, 6.6, 4);
      ctx.rotate(angle);
      const felt = ctx.createRadialGradient(-4, -5, .4, 0, 0, 12);
      felt.addColorStop(0, '#faffab');
      felt.addColorStop(.58, '#c7ee27');
      felt.addColorStop(1, '#75a500');
      dot(0, 0, 11.5, felt);
      ctx.clip();
      ctx.beginPath();
      ctx.moveTo(-12, -6);
      ctx.bezierCurveTo(-3, -7, -3, 7, -12, 6);
      ctx.moveTo(12, -6);
      ctx.bezierCurveTo(3, -7, 3, 7, 12, 6);
      ctx.strokeStyle = '#ffffeb';
      ctx.lineWidth = 1.55;
      ctx.stroke();
      ctx.restore();
    }

    const colors = ['#ffcc6d', '#ff6961', '#79deff', '#fff1aa', '#bbeb72'];
    const lamps = [];
    for (const x of [0, 240]) {
      ctx.beginPath();
      ctx.moveTo(x, 5);
      ctx.quadraticCurveTo(x + 120, 45, x + 240, 5);
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = '#122c37';
      ctx.stroke();
      ball(x + 120, x ? .64 : -.49);
      for (const i of [-4, -3, -2, -1, 1, 2, 3, 4]) {
        const dx = i * 27, y = 25 - 20 * (dx / 120) ** 2;
        const color = colors[lamps.length % colors.length];
        lamps.push({ x: x + 120 + dx, y: y + 9, color });
        ctx.fillStyle = '#173439';
        ctx.fillRect(x + 117.5 + dx, y - 1, 5, 6);
        ctx.save();
        ctx.translate(x + 120 + dx, y + 9);
        ctx.rotate(dx / 340);
        ctx.scale(1, 1.36);
        ctx.shadowColor = color;
        ctx.shadowBlur = 13;
        dot(0, 0, 3.8, color);
        dot(-.8, -.8, 2, '#fffce6');
        ctx.restore();
      }
    }
    const image = tile.toDataURL();
    ctx.clearRect(0, 0, 480, 64);
    for (const { x, y, color } of lamps) {
      const halo = ctx.createRadialGradient(x, y, 0, x, y, 19);
      halo.addColorStop(0, '#ffffff');
      halo.addColorStop(.27, color + 'af');
      halo.addColorStop(1, color + '00');
      dot(x, y, 19, halo);
    }
    return { image, light: tile.toDataURL() };
  }

  function layer(parent, cls) {
    const node = document.createElement('div');
    node.className = cls;
    node.setAttribute('aria-hidden', 'true');
    node.inert = true;
    parent.prepend(node);
    return node;
  }

  function snow(parent, count) {
    for (let i = 0; i < count; i++) {
      const flake = document.createElement('span');
      const speed = 9 + Math.random() * 12;
      const crystal = i % 3 === 0;
      if (crystal) {
        flake.className = 'winter-crystal';
        flake.style.fontSize = (11 + Math.random() * 7) + 'px';
      }
      flake.style.left = (i + Math.random()) / count * 100 + '%';
      flake.style.opacity = .32 + Math.random() * .48;
      flake.style.setProperty('--period', speed + 's');
      flake.style.setProperty('--phase', -Math.random());
      parent.appendChild(flake);
    }
  }

  const art = garland();
  if (!art) return;
  const layers = [];
  for (const header of document.querySelectorAll('.hero, .topbar, .login')) {
    const decor = layer(header, 'winter-header');
    decor.style.setProperty('--spruce', 'url(' + art.image + ')');
    decor.style.setProperty('--lamps', 'url(' + art.light + ')');
    snow(decor, header.classList.contains('topbar') ? 60 : 108);
    layers.push(decor);
  }
  const app = document.getElementById('app');
  for (const side of ['left', 'right']) {
    const edge = layer(app || document.body, 'winter-edge winter-' + side);
    snow(edge, app ? 42 : 66);
    layers.push(edge);
  }
  document.body.classList.add('winter');

  // Долгая смена, возвращение из сна и восстановление вкладки из кеша.
  let timer;
  function checkDate() {
    clearTimeout(timer);
    const left = end - Date.now();
    if (left > 0) {
      timer = setTimeout(checkDate, Math.min(left, 3600000));
      return;
    }
    document.body.classList.remove('winter');
    layers.forEach(node => node.remove());
    document.removeEventListener('visibilitychange', checkDate);
    window.removeEventListener('pageshow', checkDate);
  }
  document.addEventListener('visibilitychange', checkDate);
  window.addEventListener('pageshow', checkDate);
  checkDate();
})();
