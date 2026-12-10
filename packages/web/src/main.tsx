import { createRoot } from 'react-dom/client';
import 'katex/dist/katex.min.css';
import './theme.css';
import './styles.css';
import { syncTitleBarOverlay } from './themeSync';
import { DocController } from './editor/controller';
import { App } from './ui/App';

syncTitleBarOverlay();

const controller = new DocController();
void controller.init();
// Exposed for debugging and for the review UI to hook into.
(window as unknown as { qwrite: DocController }).qwrite = controller;

createRoot(document.getElementById('root')!).render(<App controller={controller} />);
