// alarm-drill.mjs 的 loader：把 dist/runtime/twin-runtime.mjs 的工厂在内存里包一层，
// 第 DT_DRILL_STEP_AT 帧之后 rt.step() 抛出异常。抛出的错误对象与真实 behavior 抛出的完全同构，
// 因此被检的 scene-world 的 try/catch、analytics 派生、alarm-ledger、serve 接口与界面全部按生产代码走。
const TARGET = /\/twin-runtime\.mjs$/;

export async function load(url, context, next) {
  const result = await next(url, context);
  if (!TARGET.test(url) || result.source == null) return result;
  const at = Number(process.env.DT_DRILL_STEP_AT ?? 40);
  const source =
    String(result.source) +
    `\n{\n  const __real = createTwinRuntime;\n` +
    `  createTwinRuntime = async (...args) => {\n    const rt = await __real(...args);\n    const step = rt.step.bind(rt);\n    let n = 0;\n` +
    `    rt.step = () => {\n      if (++n > ${at}) throw new Error('DT_DRILL: 测试在运行时边界注入的步进异常 @ 第 ' + n + ' 帧');\n      return step();\n    };\n    return rt;\n  };\n}\n`;
  return { ...result, source };
}
