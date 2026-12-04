import { mountHomePanel } from '../features/home.ts';
import '../shell-registry.ts';

globalThis.__AGT_SHELL__?.registerSlice('home', (ctx) => {
  const dispose = mountHomePanel(ctx.config, { generation: ctx.generation });
  return { dispose };
});
