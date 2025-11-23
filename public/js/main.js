// Pequenas interações podem ser adicionadas aqui
document.addEventListener('DOMContentLoaded', () => {
  // Exemplo: atenuar header ao rolar
  const header = document.querySelector('.header');
  const onScroll = () => {
    if (window.scrollY > 10) {
      header.style.background = 'rgba(20,20,27,0.92)';
    } else {
      header.style.background = 'rgba(20,20,27,0.8)';
    }
  };
  window.addEventListener('scroll', onScroll);

  // Seleção de cards (apenas animação de entrada)
  const cards = document.querySelectorAll('.card');

  // Animação de entrada suave para cards (fade + slide)
  const io = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (entry.isIntersecting) {
        entry.target.classList.add('in-view');
        io.unobserve(entry.target);
      }
    });
  }, { threshold: 0.15 });
  cards.forEach(card => io.observe(card));

  // Atualização em tempo quase real do status na página de Status
  const timeline = document.querySelector('#status-timeline');
  const statusText = document.querySelector('.status-pill span');
  if (timeline && statusText) {
    const items = Array.from(timeline.querySelectorAll('.timeline-item'));
    const connectors = Array.from(timeline.querySelectorAll('.timeline-connector'));

    const applyStage = (idx) => {
      items.forEach((item, i) => {
        const node = item.querySelector('.timeline-node');
        const label = item.querySelector('.timeline-label');
        node.classList.remove('done','current');
        label.classList.remove('done','current');
        if (i < idx) {
          node.classList.add('done');
          label.classList.add('done');
        } else if (i === idx) {
          node.classList.add('current');
          label.classList.add('current');
        }
      });
      connectors.forEach((conn, i) => {
        conn.classList.toggle('future', i < idx ? false : true);
      });
    };

    const poll = () => {
      fetch('/status.json', { credentials: 'same-origin' })
        .then(r => r.json())
        .then(data => {
          if (!data || data.stageIdx == null) return;
          statusText.textContent = data.statusLabel || statusText.textContent;
          applyStage(Number(data.stageIdx));
        })
        .catch(() => {});
    };
    // Inicial e intervalo
    poll();
    setInterval(poll, 20000);
  }
});