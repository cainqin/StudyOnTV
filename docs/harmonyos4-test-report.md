# HarmonyOS 4.x / Skyworth 真机测试报告

日期：2026-11-08  
版本：0.3.21（versionCode 26）  
构建类型：Debug

## 1. 构建结果

| 项目 | 结果 |
|---|---|
| JDK | Temurin 17.0.19 |
| Gradle | 8.13 |
| Android SDK | platform 36 / build-tools 36.0.0、35.0.0 / platform-tools 37.0.1 |
| mobileDebug | 构建成功：`release-artifacts/StudyOnTV-Mobile-Debug-0.3.21.apk` |
| tvDebug | 构建成功：`release-artifacts/StudyOnTV-TV-Debug-0.3.21.apk` |

构建时使用腾讯 Android SDK 镜像和阿里云 Maven 镜像；项目目录含中文，已在 `gradle.properties` 增加 `android.overridePathCheck=true`。

| 安装包 | 包名 | 大小 | SHA-256 |
|---|---|---|---|
| StudyOnTV-Mobile-Debug-0.3.21.apk | `com.studyontv.mobile.debug` | 2,920,297 字节 | `3C0882FEDC8972DD1DAFAA4F37A52849A32BDCEC6FC68775D01B2327E4F81A97` |
| StudyOnTV-TV-Debug-0.3.21.apk | `com.studyontv.tv.debug` | 2,915,346 字节 | `C93511B46BFF67584A69BFF520A262529751B1C31E17DB7C280DC5EC6EAA29AB` |

## 2. 设备测试状态

| 设备 | 系统 | 安装 | 答题 | 悬浮窗 | 无障碍 | 计时 | 重启恢复 | 备注 |
|---|---|---|---|---|---|---|---|---|
| 华为 MatePad 11.5（BTK-W00） | HarmonyOS 4.2.0 | 待测 | 待测 | 待测 | 待测 | 待测 | 待测 | 需要真机连接 |
| 华为 P40 Pro（ELS-AN10） | HarmonyOS 4.2.0 | 待测 | 待测 | 待测 | 待测 | 待测 | 待测 | 需要真机连接 |
| Redmi Note 9 Pro | Android / MIUI | 待测 | 待测 | 待测 | 待测 | 待测 | 待测 | 需要真机连接 |
| 创维 / 酷开 Android 电视 | Android | 待测 | 待测 | 待测 | 待测 | 待测 | 待测 | 需要电视型号和 ADB |

当前未检测到已连接的 ADB 设备，真机测试尚未开始。

## 3. 已验证的代码改动

| 改动 | 文件 | 说明 |
|---|---|---|
| 华为 / 荣耀品牌引导 | `OnboardingActivity.kt` | 增加纯净模式、应用启动管理、电池、使用情况访问说明 |
| Redmi 手机引导 | `OnboardingActivity.kt` | 增加显示悬浮窗、后台弹出界面、自启动、省电策略、最近任务上锁 |
| 创维 / 酷开电视引导 | `OnboardingActivity.kt` | 补充悬浮窗、电视管家自启动、后台运行说明 |
| 自启动管理入口 | `OnboardingActivity.kt` | 华为/荣耀/小米尝试打开系统自启动管理，失败回退应用详情 |
| 荣耀桌面识别 | `Foreground.kt` | 补充 `com.hihonor.android.launcher` |
| 路径兼容 | `app/native/gradle.properties` | 增加 `android.overridePathCheck=true`，支持中文目录构建 |

## 4. 待执行测试用例

- 首次安装、设置密码、权限引导。
- 悬浮窗、无障碍、使用情况访问、自启动、电池优化。
- 单选、多选、判断、填空、主观题。
- 公式、手写、语音。
- 三种玩法、正确率、星级奖励、加练池、间隔重复。
- 时段、节假日、自由时段、每日上限。
- 到点弹学习页、剩余时间角标、设置保护、临时解锁/锁定。
- 切后台、熄屏/亮屏、重启、强杀、撤销权限后的恢复。
- 家长面板跨设备访问、题库导入导出、AI 批改。
- 创维电视遥控器方向键、确定、返回。

## 5. 已知限制

- Debug 包与正式包包名不同，Pgyer 更新会被拒绝安装。
- HarmonyOS 4.2 部分机型没有“使用情况访问”入口，需要按悬浮窗 + 无障碍模式计时。
- HarmonyOS NEXT 不支持 APK，本报告不涉及。
- 创维电视型号和 Android 版本待补充，部分权限入口可能因型号不同而变化。
