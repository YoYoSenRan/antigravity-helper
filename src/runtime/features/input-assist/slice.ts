import { mountInputAssist } from './index.ts';
import '../../registry.ts';

globalThis.__AGT_SHELL__?.registerSlice('input-assist', (ctx) => {
  const dispose = mountInputAssist(ctx.config, { generation: ctx.generation });
  return { dispose };
});
