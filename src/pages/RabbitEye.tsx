import './RabbitHeader.css';

function drawEye() {
  let seed = 41;
  const rand = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const layers = ['', '', '', ''];
  function point(x: number, y: number, intensity: number) {
    const layer = Math.min(3, Math.floor(intensity * 4));
    layers[layer] += `M${x.toFixed(1)} ${y.toFixed(1)}h.01`;
  }

  for (let n = 0; n < 1800; n++) {
    const x = rand() * 200 - 100;
    const spread = 1 + rand() ** 4 * 19;
    const arc = Math.cos(x * Math.PI / 200);
    const y = arc * (n % 2 ? 40 : -45) - x * .06;
    point(x, y + spread * (rand() - .5), rand() / Math.sqrt(spread));
  }
  for (let n = 0; n < 230; n++) {
    const angle = n * Math.PI / 115;
    const light = rand();
    for (let j = 0; j < 8; j++) {
      const r = 16 + rand() * 25;
      point(r * Math.cos(angle), r * Math.sin(angle), light * rand() + (r < 19 ? .35 : 0));
    }
  }
  for (let n = 0; n < 500; n++) {
    point(rand() * 240 - 120, rand() * 130 - 65, rand() ** 4 * .88);
  }
  return layers;
}

const particles = drawEye();

export function RabbitEye() {
  return (
    <svg aria-hidden="true" className="rabbit-eye" viewBox="-120 -65 240 130" stroke="currentColor" strokeLinecap="round">
      {particles.map((d, i) => <path key={i} d={d} strokeWidth={1.2 + i * .42} opacity={[.24, .54, .85, 1][i]} />)}
      <circle cx="-10" cy="-12" r="3" fill="white" />
    </svg>
  );
}
