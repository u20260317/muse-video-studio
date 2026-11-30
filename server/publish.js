'use strict';
// 发布分发：成片一键多平台发布任务。
// 平台账号各自用独立会话窗口登录（Electron 主进程维护），执行端在主进程：
// 打开平台上传页 → 挂载视频文件 → 填标题/简介/标签 → 点发布 → 回报状态。
// 本模块只管任务数据与平台清单；执行细节在 electron/main.js 的发布执行器。
const PLATFORMS = [
  { id: 'douyin', name: '抖音', region: '大陆', home: 'https://creator.douyin.com/', hint: '创作者中心登录后自动上传' },
  { id: 'kuaishou', name: '快手', region: '大陆', home: 'https://cp.kuaishou.com/', hint: '创作者服务平台' },
  { id: 'bilibili', name: '哔哩哔哩', region: '大陆', home: 'https://member.bilibili.com/', hint: '创作中心；分区需人工选时窗口会留给你点' },
  { id: 'xiaohongshu', name: '小红书', region: '大陆', home: 'https://creator.xiaohongshu.com/', hint: '创作服务平台' },
  { id: 'shipinhao', name: '视频号', region: '大陆', home: 'https://channels.weixin.qq.com/', hint: '视频号助手' },
  { id: 'youtube', name: 'YouTube', region: '国际', home: 'https://studio.youtube.com/', hint: 'YouTube Studio；走系统代理，发布向导后几步可能需手动确认' },
  { id: 'tiktok', name: 'TikTok', region: '国际', home: 'https://www.tiktok.com/upload', hint: '走系统代理' },
  { id: 'baijiahao', name: '百家号', region: '大陆', home: 'https://baijiahao.baidu.com/', hint: '百度百家号创作者平台' },
  { id: 'toutiao', name: '头条号', region: '大陆', home: 'https://mp.toutiao.com/', hint: '头条/西瓜视频发布' },
  { id: 'fanqie', name: '番茄视频', region: '大陆', home: 'https://pugc.yueduwuxian.com/fqvideo/home', hint: '番茄视频创作平台' },
  { id: 'weibo', name: '微博', region: '大陆', home: 'https://weibo.com/', hint: '微博发视频（标题并入正文）' },
  { id: 'instagram', name: 'Instagram', region: '国际', home: 'https://www.instagram.com/', hint: '走系统代理；网页版发帖流程步数多，可能需手动接手后几步' },
];
const byId = (id) => PLATFORMS.find((p) => p.id === id) || null;
module.exports = { PLATFORMS, byId };
