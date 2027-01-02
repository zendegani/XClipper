// Popup browser entry point. Mounts the popup onto document and disposes
// listeners and timers when the popup page closes.
import { mountPopup } from './mount';

const { dispose } = mountPopup(document);
window.addEventListener('pagehide', dispose, { once: true });
