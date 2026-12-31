import '@fontsource/space-grotesk/400.css';
import '@fontsource/space-grotesk/700.css';
import './style.css';

declare const __APP_VERSION__: string;

document.querySelector<HTMLSpanElement>('#version')!.textContent = __APP_VERSION__;
