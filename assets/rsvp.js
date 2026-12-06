const form = document.querySelector('.form');
const guest = form.querySelector('#name');
const guests = form.querySelector('#count');
const notice = form.querySelector('output');
const send = form.querySelector('button');
let receiptKey = crypto.randomUUID();
try {
  receiptKey = localStorage.getItem('wedding-receipt') || receiptKey;
  localStorage.setItem('wedding-receipt', receiptKey);
} catch { /* The current page retains its key if storage is unavailable. */ }
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (send.disabled) return;
  if (!guest.value.trim()) {
    notice.textContent = '请填写姓名。';
    guest.focus();
    return;
  }
  send.disabled = true;
  notice.textContent = '正在提交…';
  try {
    const response = await fetch('/api/rsvp', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({key: receiptKey, name: guest.value.trim(), guests: guests.valueAsNumber})
    });
    if (!response.ok || !(await response.json()).saved) throw Error();
    notice.textContent = '已收到，' + guest.value.trim() + '，婚礼见！共 ' + guests.value + ' 位。';
    send.textContent = '更新回执';
  } catch {
    notice.textContent = '暂未确认收到，请稍后再试。';
  } finally {
    send.disabled = false;
  }
});
