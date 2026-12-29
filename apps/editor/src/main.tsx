import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';
import './ui-simplification.css';
import './studio.css';
import './finish.css';
import './lightcraft-panel.css';

import { initLogos } from './frame-ui/LocalLogoLibrary';

const root = createRoot(document.getElementById('root')!);
let revision = 0;
const render = () => root.render(<App logoRevision={++revision} />);
void initLogos(render).then(render);
