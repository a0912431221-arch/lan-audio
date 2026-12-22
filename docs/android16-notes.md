# 一加 ColorOS / Android 16 验证说明

设备信息由用户提供，目前还未连接实际手机做采集测试。

## 平台约束

- 内部播放捕获必须经 MediaProjection 系统授权，且源应用允许被捕获。
- 用户从系统状态栏停止共享或系统撤销授权时，应立即停止采集并释放录音与网络资源。
- Android 官方说明 Android 15 QPR1 及以后可能在锁屏时自动结束屏幕投影；不得把普通前台服务当作可以绕过系统授权或锁屏策略的手段。
- 手机切换 App 后持续传音与锁屏后持续传音分开验证。ColorOS 实际省电策略需以该机型实测为准，不预设要求关闭系统保护。

## 首次真机测试

1. 手机与电脑连接同一个 Wi-Fi，或连接到彼此可达的同一 VPN overlay。电脑启动服务并打开 localhost 监听台。若 VPN 开启了“禁止局域网访问”或 kill switch，请先允许局域网/本地网络流量。
2. 两端安装 0.1.4，手机自动寻找电脑，在电脑上点“允许并监听”。选择麦克风，授权后说话，检查电脑是否听见。首次找不到时再输入电脑的 Wi-Fi 或 VPN 虚拟网卡地址重试，并另测六位码配对。
3. 停止传音，再选择内部声音，经过系统授权后在允许捕获的音乐或视频 App 中播放音频。
4. 持续播放至少 15 分钟，检查两端的状态、接收量和实际声音。保持手机亮屏并离开 Wi-Fi 覆盖 30 秒，再返回原网络。确认无需重新配对或点击，能听到此刻的声音，断线期间的内容没有被补播。记下 Wi-Fi 恢复到重新听见声音的时间。
5. 再次断开 Wi-Fi，在重连期间从持续通知点停止。恢复 Wi-Fi 后应保持停止。再验证电脑单独停止监听不会被重试重新开启。
6. 重新打开应用，确认能认出原电脑，无需再次输入配对码，且不会自行采集。电脑端忘记配对后，手机应无法再凭旧记录恢复。
7. 单独测试切换应用、锁屏及从系统结束共享。如果系统停止投影，应用应停止并提示重新授权，这与网络故障区分记录。

## 官方依据

- https://developer.android.com/media/platform/av-capture
- https://developer.android.com/media/grow/media-projection
- https://developer.android.com/about/versions/15/behavior-changes-all#media-projection-status-bar-chip
- https://developer.android.com/about/versions/16/behavior-changes-all
