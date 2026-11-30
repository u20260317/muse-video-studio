'use strict';
// 悬浮球与主进程的桥：拖动时只报相对位移，点击/右键菜单各一条消息。
const { ipcRenderer } = require('electron');
window.mvsBall = {
  dragStart: () => ipcRenderer.send('ball:dragstart'),
  drag: (dx, dy) => ipcRenderer.send('ball:drag', { dx, dy }),
  dragEnd: () => ipcRenderer.send('ball:dragend'),
  click: () => ipcRenderer.send('ball:click'),
  menu: () => ipcRenderer.send('ball:menu'),
};
