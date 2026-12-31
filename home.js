const v = document.getElementById('clip'), b = document.getElementById('snd'), calm = matchMedia('(prefers-reduced-motion:reduce)').matches;
b.onclick = () => { v.muted = !v.muted; b.textContent = v.muted ? 'Sound on' : 'Sound off'; v.play(); };
if (calm) { v.controls = true; b.hidden = true; b.style.display = 'none'; }
else {
  new IntersectionObserver(e => e[0].isIntersecting ? v.play().catch(() => { v.controls = true; }) : v.pause(), { threshold: .3 }).observe(v);
  // the clip bar starts as long as the match, then shrinks to 18 seconds when you reach it
  const bar = document.querySelector('.cutdown'); bar.classList.add('wait'); document.documentElement.classList.add('js');
  new IntersectionObserver((e, o) => { if (e[0].isIntersecting) { o.disconnect(); setTimeout(() => bar.classList.remove('wait'), 350); } }, { threshold: .6 }).observe(document.getElementById('bars'));
}
