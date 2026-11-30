'use strict';
/*
 * 给 Windows 可执行文件盖上莲花图标 + 产品版本信息。
 *
 * 为什么需要它：electron-builder 在 Linux 上给 exe 盖图标要靠 wine 跑 rcedit，
 * 本机没 wine 时它会静默跳过，产物 exe 就顶着 Electron 的默认原子图标出厂
 * （v0.12.2 实测翻车：exe 里提取出来的就是原子图）。
 * 这里用纯 JS 的 resedit 在构建后直接改 PE 资源，不依赖 wine。
 *
 * 用法：node tools/stamp-icon.js [exe 路径] [ico 路径]
 * 默认 exe = dist/win-unpacked/Muse Video Studio.exe，ico = build/icon.ico
 */
const fs = require('fs');
const path = require('path');
const { NtExecutable, NtExecutableResource, Resource, Data } = require('resedit');

const root = path.join(__dirname, '..');
const exePath = process.argv[2] || path.join(root, 'dist', 'win-unpacked', 'Muse Video Studio.exe');
const icoPath = process.argv[3] || path.join(root, 'build', 'icon.ico');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const exeData = fs.readFileSync(exePath);
const exe = NtExecutable.from(exeData, { ignoreCert: true });
const res = NtExecutableResource.from(exe);

// 1) 图标：用 build/icon.ico 的全尺寸帧替换资源组 1（主图标组）
const iconFile = Data.IconFile.from(fs.readFileSync(icoPath));
Resource.IconGroupEntry.replaceIconsForResource(res.entries, 1, 1033, iconFile.icons.map((i) => i.data));
console.log('icons stamped:', iconFile.icons.map((i) => i.width + 'x' + i.height).join(', '));

// 2) 版本信息：产品名/描述/公司/版本，任务栏与文件属性里显示正名
const versions = Resource.VersionInfo.fromEntries(res.entries);
if (versions.length) {
  const vi = versions[0];
  const lang = { lang: 1033, codepage: 1200 };
  vi.setStringValue(lang, 'ProductName', 'Muse Video Studio');
  vi.setStringValue(lang, 'FileDescription', 'Muse Video Studio · AI 视频创作台');
  vi.setStringValue(lang, 'CompanyName', 'Muse Video Studio');
  vi.setStringValue(lang, 'OriginalFilename', 'Muse Video Studio.exe');
  vi.setFileVersion(String(pkg.version) + '.0', 1033);
  vi.outputToResourceEntries(res.entries);
  console.log('version info stamped:', pkg.version);
}

res.outputResource(exe);
fs.writeFileSync(exePath, Buffer.from(exe.generate()));
console.log('done:', exePath);
