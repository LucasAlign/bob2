// "Add a photo" next to the microphone. The photo is shrunk in the browser (longest side 1600 px, JPEG)
// before it goes to Bob, and is only used for that one answer.

export function shrinkPhoto(file, { longest = 1600, quality = 0.82 } = {}) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\//.test(file.type)) { reject(new Error('That isn’t a photo. Pick a picture instead.')); return; }
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      const scale = Math.min(1, longest / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext('2d');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('I couldn’t open that photo. Try another one.')); };
    image.src = url;
  });
}

export function photoPicker({ $, onChange }) {
  let current = '';
  const input = $('photo-input');
  const preview = $('photo-preview');
  const set = value => {
    current = value;
    preview.replaceChildren();
    preview.hidden = !value;
    $('request').required = !value;
    $('request').placeholder = value ? 'Ask about this photo, or just press send' : 'Ask Bob to do something…';
    if (value) {
      const image = document.createElement('img');
      image.src = value;
      image.alt = 'Your photo';
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'quiet';
      remove.textContent = 'Remove photo';
      remove.addEventListener('click', () => { set(''); $('request').focus(); });
      preview.append(image, remove);
    }
    onChange?.(value);
  };
  $('photo').addEventListener('click', () => input.click());
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    $('voice-note').textContent = 'Getting your photo ready…';
    try { set(await shrinkPhoto(file)); $('voice-note').textContent = ''; $('request').focus(); }
    catch (error) { $('voice-note').textContent = error.message; }
  });
  return { get: () => current, clear: () => set('') };
}
