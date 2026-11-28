// Node 测试加载钩子：源码按 TS 惯例以 .js 书写相对导入，
// 在 Node 直接运行 .ts（类型擦除）时把 .js 解析回 .ts。
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith('./') || specifier.startsWith('../')) &&
      specifier.endsWith('.js')
    ) {
      try {
        return nextResolve(specifier.slice(0, -3) + '.ts', context);
      } catch {
        // 落到默认解析
      }
    }
    return nextResolve(specifier, context);
  },
});
