const $ = id => document.getElementById(id);
fetch('/api/login-state').then(r => r.json()).then(s => { $('locked').hidden = !s.locked; $('f').hidden = s.locked; });
$('f').addEventListener('submit', async e => {
  e.preventDefault();
  const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: $('pw').value }) });
  if (r.ok) location.href = '/';
  else $('m').textContent = (await r.json()).error;
});
