// Background service worker entry point. Registers context menus, batch
// engines, legacy settings migration, and the single router-backed message listener.
import { initBackground } from './bootstrap';

initBackground();
