'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const call = (c) => (...a) => ipcRenderer.invoke(c, ...a);
const on = (c) => (fn) => { ipcRenderer.on(c, (_e, ...a) => fn(...a)); };
contextBridge.exposeInMainWorld('mado', {
  ready: call('ready'), state: call('state'), qr: call('qr'), newPin: call('new-pin'), setAirplay: call('set-airplay'),
  screens: call('screens'), pick: call('pick'), soundOutput: call('sound-output'),
  soundAgain: call('sound-again'), keepAwake: call('keep-awake'), fullscreen: call('fullscreen'), onTop: call('on-top'),
  control: call('control'), input: (m) => ipcRenderer.send('input', m), onControlLost: on('control-lost'), onControlState: on('control-state'), askControl: call('ask-control'),
  menu: call('menu'), popDo: call('pop-do'), onPopState: on('pop-state'),
  recStart: call('rec-start'), recData: call('rec-data'), recStop: call('rec-stop'), openRecordings: call('open-recordings'),
  onState: on('state'), onAirplayEvent: on('airplay-event'), onAirplayMedia: on('airplay-media'),
});
