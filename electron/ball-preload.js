'use strict';
// 悬浮球与主进程的桥：拖动时只报相对位移，点击/右键菜单各一条消息。
// 必须走 contextBridge：窗口开着 contextIsolation，直接给 window 赋值页面拿不到（v0.14.2 修，之前球拖不动/点不动就是这个原因）。
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('mvsBall', {
  dragStart: () => ipcRenderer.send('ball:dragstart'),
  drag: (dx, dy) => ipcRenderer.send('ball:drag', { dx, dy }),
  dragEnd: () => ipcRenderer.send('ball:dragend'),
  click: () => ipcRenderer.send('ball:click'),
  menu: () => ipcRenderer.send('ball:menu'),
});
