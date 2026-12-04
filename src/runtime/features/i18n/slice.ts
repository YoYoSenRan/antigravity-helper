import type { TextTranslator } from '../../../shared/features/i18n.ts';
import { mountI18n } from './index.ts';
import '../../registry.ts';

globalThis.__AGT_SHELL__?.registerSlice('i18n', (ctx) => {
  let translator: TextTranslator | null = null;
  const dispose = mountI18n({
    overrides: ctx.i18nOverrides,
    onTranslatorReady: (next) => {
      translator = next;
      ctx.setI18nTranslator(next);
    },
  });
  return {
    dispose: () => {
      ctx.setI18nTranslator(null);
      dispose();
    },
    translator: translator!,
  };
});
