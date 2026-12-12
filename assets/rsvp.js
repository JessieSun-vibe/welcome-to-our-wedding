const EMAIL_ENDPOINT = 'https://formsubmit.co/ajax/byjessiesun@gmail.com';

const form = document.querySelector('.form');
const guest = form.querySelector('#name');
const guests = form.querySelector('#count');
const arrival = form.querySelector('#arrival');
const notice = form.querySelector('output');
const send = form.querySelector('.submit-btn');
const chips = Array.from(form.querySelectorAll('.chip-btn'));

let receiptKey = (typeof crypto !== 'undefined' && crypto.randomUUID)
  ? crypto.randomUUID()
  : String(Date.now()) + '-' + Math.random().toString(16).slice(2);
try {
  receiptKey = localStorage.getItem('wedding-receipt') || receiptKey;
  localStorage.setItem('wedding-receipt', receiptKey);
} catch { /* Retain in-memory receipt key when storage is unavailable. */ }

const copyBtn = document.querySelector('.copy-addr-btn');
if (copyBtn) {
  copyBtn.addEventListener('click', async () => {
    const addr = copyBtn.dataset.address || '';
    if (!addr) return;
    try {
      await navigator.clipboard.writeText(addr);
      copyBtn.textContent = '已复制地址';
      setTimeout(() => { copyBtn.textContent = '复制酒店地址'; }, 2000);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = addr;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        copyBtn.textContent = '已复制地址';
        setTimeout(() => { copyBtn.textContent = '复制酒店地址'; }, 2000);
      } catch { /* ignore */ }
      document.body.removeChild(ta);
    }
  });
}

form.querySelectorAll('.step-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const delta = Number(btn.dataset.step) || 0;
    const current = Number.isInteger(guests.valueAsNumber) ? guests.valueAsNumber : 1;
    const next = Math.min(99, Math.max(1, current + delta));
    guests.value = String(next);
  });
});

chips.forEach(chip => {
  chip.addEventListener('click', () => {
    const val = chip.dataset.arrival || '';
    if (arrival) arrival.value = val;
    chips.forEach(c => c.setAttribute('aria-pressed', String(c === chip)));
  });
});

if (arrival) {
  arrival.addEventListener('input', () => {
    const v = arrival.value.trim();
    chips.forEach(c => c.setAttribute('aria-pressed', String(c.dataset.arrival === v)));
  });
}

function getBeijingNow() {
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date());
  } catch {
    return new Date().toISOString();
  }
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (send.disabled) return;
  const trimmedName = guest.value.trim();
  if (!trimmedName) {
    notice.dataset.state = 'error';
    notice.textContent = '请填写姓名。';
    guest.focus();
    return;
  }
  const partySize = Number(guests.value);
  if (!Number.isInteger(partySize) || partySize < 1 || partySize > 999) {
    notice.dataset.state = 'error';
    notice.textContent = '请填写正确的出席人数。';
    guests.focus();
    return;
  }
  const arrivalDate = arrival ? arrival.value.trim() : '';
  const isUpdate = send.textContent === '更新回执';
  send.disabled = true;
  delete notice.dataset.state;
  notice.textContent = '正在提交…';
  try {
    const response = await fetch(EMAIL_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      body: JSON.stringify({
        _subject: `婚礼回执${isUpdate ? '（更新）' : ''}：${trimmedName}（共 ${partySize} 位）`,
        _template: 'table',
        _captcha: 'false',
        '宾客姓名': trimmedName,
        '出席人数（含本人）': `${partySize} 位`,
        '预计到达日期': arrivalDate || '未填写',
        '提交类型': isUpdate ? '更新回执' : '首次提交',
        '提交时间（北京时间）': getBeijingNow(),
        '设备编号': receiptKey.slice(0, 8),
      }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || (data && data.success === 'false')) {
      throw new Error(data?.message || 'SUBMIT_FAILED');
    }
    notice.dataset.state = 'success';
    const arrivalNote = arrivalDate ? `（预计到达：${arrivalDate}）` : '';
    notice.textContent = `已收到，${trimmedName}，婚礼见！共 ${partySize} 位${arrivalNote}。如需修改，直接重新提交即可。`;
    send.textContent = '更新回执';
  } catch {
    notice.dataset.state = 'error';
    notice.textContent = '暂未确认收到，请稍后再试。';
  } finally {
    send.disabled = false;
  }
});
