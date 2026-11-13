package com.studyontv.tv

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        // LOCKED_BOOT 在用户解锁前到达，此时凭据存储还不可用，只排程兜底任务，不直接读配置/启动服务。
        if (action == Intent.ACTION_LOCKED_BOOT_COMPLETED) {
            Watchdog.schedule(context)
            Watchdog.scheduleAlarm(context)
            return
        }
        // 开机、部分电视的快速开机、以及应用自更新覆盖安装后，都要重新拉起管理服务
        if (action in setOf(Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED,
                "android.intent.action.QUICKBOOT_POWERON", "com.htc.intent.action.QUICKBOOT_POWERON",
                "com.tcl.android.intent.action.BOOT_COMPLETED",
                "com.hisense.intent.action.BOOT_COMPLETED")) {
            Prefs.setUpdateInProgress(context, false)
            if (action != Intent.ACTION_MY_PACKAGE_REPLACED) Watchdog.bootBroadcast(context)
            // 先排程 JobScheduler/Alarm，再尝试启动前台服务；即使系统拒绝后台启动 FGS，兜底任务仍会稍后拉起。
            Watchdog.schedule(context)
            Watchdog.scheduleAlarm(context)
            GateService.ensureRunning(context, if (action == Intent.ACTION_MY_PACKAGE_REPLACED) "update" else "boot")
            return
        }
        // 屏幕点亮 / 用户解锁 / 网络变化：进程被杀后快速拉起的兜底
        // 只在管控配置已存在时才拉起，避免干扰未配对的设备
        if (action in setOf(Intent.ACTION_SCREEN_ON, Intent.ACTION_USER_PRESENT,
                "android.net.conn.CONNECTIVITY_CHANGE", Watchdog.REVIVE_ACTION)) {
            if (GateService.running) return
            if (!Prefs.onboarded(context)) return
            Watchdog.schedule(context)
            Watchdog.scheduleAlarm(context)
            GateService.ensureRunning(context, "revive")
        }
    }
}
