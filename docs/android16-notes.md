# 一加 ColorOS / Android 16 验证说明

设备信息由用户提供，目前还未连接实际手机做采集测试。

## 平台约束

- 内部播放捕获必须经 MediaProjection 系统授权，且源应用允许被捕获。
- 用户从系统状态栏停止共享或系统撤销授权时，应立即停止采集并释放录音与网络资源。
- Android 官方说明 Android 15 QPR1 及以后可能在锁屏时自动结束屏幕投影；不得把普通前台服务当作可以绕过系统授权或锁屏策略的手段。
- 手机切换 App 后持续传音与锁屏后持续传音分开验证。ColorOS 实际省电策略需以该机型实测为准，不预设要求关闭系统保护。

## 首次真机测试

1. 手机与电脑连接同一个 Wi-Fi，电脑启动服务并打开 localhost 监听台。
2. 安装 APK，填写电脑局域网地址及配对码。选择麦克风，授权后说话，检查电脑是否听见。
3. 停止传音，再选择内部声音，经过系统授权后在允许捕获的音乐或视频 App 中播放音频。
4. 分别验证切换 App、系统停止共享、断开 Wi-Fi、重新连接、重复停止/开始；检查界面状态与采集通知。
5. 单独测试锁屏。如果系统停止投影，App 应停止并提示重新授权，这与网络故障区分记录。

## 官方依据

- https://developer.android.com/media/platform/av-capture
- https://developer.android.com/media/grow/media-projection
- https://developer.android.com/about/versions/15/behavior-changes-all#media-projection-status-bar-chip
- https://developer.android.com/about/versions/16/behavior-changes-all
