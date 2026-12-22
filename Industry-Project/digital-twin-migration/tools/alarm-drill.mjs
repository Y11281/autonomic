// 告警 UI 门专用：给忠实运行时注入一次步进异常，用来验证 W3 全链路（异常 → 结构化落账 → 告警账本 → 接口 → 界面 → 确认）。
// 只改内存中加载的模块文本，磁盘上的生产代码一个字节都不动；生产启动路径完全不引用本文件。
import { register } from 'node:module';

register('./alarm-drill-hook.mjs', import.meta.url);
