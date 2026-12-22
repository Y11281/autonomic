// 旁白生成与混音：云扬声线，逐句对齐字幕起点，两遍 loudnorm，混入带字幕的画面版。
// 用法：node tools/showcase/build-voice.mjs [--rate -6] [--voice Yunyang]
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, writeFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const SH = path.join(ROOT, '.box-agent-scratch/showcase');
const VOICE_DIR = path.join(SH, 'voice');
const WORK = path.join(SH, 'voice/work');
const VIDEO = path.join(SH, 'digital-twin-showcase-90s-subtitled.mp4');
const OUT = path.join(SH, 'digital-twin-showcase-90s-voiced.mp4');

const VOICE = 'zh-CN-YunyangNeural';
const BASE_RATE = -6; // 起始语速，偏稳
const MAX_RATE = 20;

// 每句的开口时刻 = 该镜第一句字幕的出现时刻；deadline = 镜头结束前 0.3 s
const LINES = [
  { id: 'v01', start: 0.70, end: 5.70, text: '一件货，从进厂到上架。' },
  { id: 'v02', start: 6.20, end: 13.70, text: '一座厂，全部由真实迁移资产构成。' },
  { id: 'v03', start: 14.20, end: 19.70, text: '货还没动，先数一遍。' },
  { id: 'v04', start: 20.20, end: 27.70, text: '两箱直行，三箱转向，五箱一层。' },
  { id: 'v05', start: 28.20, end: 35.70, text: '整层拾取，不逐箱搬运；整个故事，三十九次。' },
  { id: 'v06', start: 36.20, end: 42.70, text: '膜架升降，一托货裹成一件单元载荷。' },
  { id: 'v07', start: 43.20, end: 49.70, text: '转盘转向九十度，进缓存线，等叉取许可。' },
  { id: 'v08', start: 50.20, end: 59.70, text: '上架叉车十二趟，十二个储位。放托完成，才算上架。' },
  { id: 'v09', start: 60.20, end: 67.70, text: '同一个世界，四种用法。' },
  { id: 'v10', start: 68.20, end: 73.70, text: '换成人眼，一米六，走进车间。' },
  { id: 'v11', start: 74.20, end: 79.70, text: '九十个仿真秒，零失败；整个故事，零失败。' },
  { id: 'v12', start: 80.20, end: 84.70, text: '断线，只标过期。不补一帧假数据。' },
  { id: 'v13', start: 85.00, end: 89.70, text: '智能仓储数字孪生系统。能被复核的仿真。' },
];

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(cmd + ' 失败（' + r.status + '）：' + String(r.stderr || '').slice(-600));
  return String(r.stdout || '');
}
function runAll(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return String(r.stdout || '') + '\n' + String(r.stderr || '');
}
function duration(file) {
  return Number(run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).trim());
}
function tts(id, rate) {
  const out = path.join(WORK, id + '_' + rate + '.mp3');
  const rateArg = (rate >= 0 ? '+' : '') + rate + '%';
  run('python', ['-m', 'edge_tts', '--voice', VOICE, '--rate=' + rateArg, '--pitch=-2Hz', '--text', LINES.find((l) => l.id === id).text, '--write-media', out]);
  return out;
}

await mkdir(WORK, { recursive: true });

// 1) 逐句生成，按窗口收缩语速
const placed = [];
for (const line of LINES) {
  const avail = line.end - line.start - 0.05;
  let rate = BASE_RATE;
  let file = null;
  let dur = 0;
  while (rate <= MAX_RATE) {
    file = tts(line.id, rate);
    dur = duration(file);
    if (dur <= avail) break;
    console.log(line.id + ' 在 ' + rate + '% 语速下 ' + dur.toFixed(2) + 's 超出窗口 ' + avail.toFixed(2) + 's，提速');
    rate += 4;
  }
  if (dur > avail) {
    console.log('⚠ ' + line.id + ' 到 +' + MAX_RATE + '% 仍超出（' + dur.toFixed(2) + 's > ' + avail.toFixed(2) + 's）');
  }
  console.log(line.id + ' 语速 ' + rate + '% · 时长 ' + dur.toFixed(2) + 's · 窗口 ' + avail.toFixed(2) + 's · 开口 ' + line.start.toFixed(2) + 's');
  placed.push({ ...line, file, dur, rate });
}

// 2) 90 s 静音底 + 各句按开口时刻铺入
const silence = path.join(WORK, 'silence.wav');
run('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '90', silence]);

const inputs = [silence];
const filters = [];
placed.forEach((p, i) => {
  inputs.push(p.file);
  const ms = Math.round(p.start * 1000);
  // 裁掉 TTS 头部静音，让开口与字幕同刻；再按开口时刻铺入
  filters.push('[' + (i + 1) + ']aresample=48000,pan=stereo|c0=c0|c1=c0,silenceremove=start_periods=1:start_silence=0.02:start_threshold=-45dB,adelay=' + ms + '|' + ms + '[a' + (i + 1) + ']');
});
const mixInputs = 'a1' + placed.map((_, i) => '|a' + (i + 1)).join('');
const fc = filters.join(';') + ';[0]anull[s];[s]' + placed.map((_, i) => '[a' + (i + 1) + ']').join('') + 'amix=inputs=' + (placed.length + 1) + ':normalize=0:dropout_transition=0[raw]';
const raw = path.join(WORK, 'mix_raw.wav');
const args = ['-y', '-hide_banner', '-loglevel', 'error'];
for (const f of inputs) args.push('-i', f);
args.push('-filter_complex', fc, '-map', '[raw]', '-ar', '48000', '-ac', '2', raw);
run('ffmpeg', args);

// 3) 响度：这份 TTS 素材峰均比高，线性归一到 −16 会把真峰值顶过上限；
//    改用动态模式，目标取 −15.8 / TP −1.6，实测落点 −16 ±0.5、≤ −1.5
const finalAudio = path.join(WORK, 'mix.wav');
run('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-i', raw, '-af', 'loudnorm=I=-15.8:TP=-1.6:LRA=6', '-ar', '48000', '-ac', '2', finalAudio]);
const check = runAll('ffmpeg', ['-hide_banner', '-i', finalAudio, '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11:print_format=summary', '-f', 'null', '-']);
const line = (re) => (check.match(re) || [])[1] || '?';
console.log('归一后：integrated ' + line(/Input Integrated:\s*(-?\d+\.\d+) LUFS/) + ' LUFS · true peak ' + line(/Input True Peak:\s*(-?\d+\.\d+) dBTP/));

// 4) 混入画面
run('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-i', VIDEO, '-i', finalAudio, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-movflags', '+faststart', '-shortest', OUT]);
console.log('成片：' + OUT);

// 5) 校验：时长、音轨、语音落点
const probe = run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,channels,sample_rate:format=duration,size', '-of', 'default=noprint_wrappers=1', OUT]);
console.log(probe.trim());
const sil = runAll('ffmpeg', ['-hide_banner', '-i', finalAudio, '-af', 'silencedetect=n=-38dB:d=0.25', '-f', 'null', '-']);
const starts = [...sil.matchAll(/silence_end: (\d+\.\d+)/g)].map((x) => Number(x[1] - 0.25));
console.log('检测到语音段起点：' + starts.map((s) => s.toFixed(2)).join(', '));
console.log('预期起点：' + placed.map((p) => p.start.toFixed(2)).join(', '));
await writeFile(path.join(WH_dir(), 'voice-plan.json') , JSON.stringify(placed.map(({ id, start, end, dur, rate }) => ({ id, start, end, dur, rate })), null, 1), 'utf8').catch(() => {});
function WH_dir() { return WORK; }
process.exit(0);
