import { mountFolderDrop } from './index.ts';
import '../../registry.ts';

globalThis.__AGT_SHELL__?.registerSlice('folder-drop', (ctx) => {
  const dispose = mountFolderDrop(ctx.config, { generation: ctx.generation });
  return { dispose };
});
