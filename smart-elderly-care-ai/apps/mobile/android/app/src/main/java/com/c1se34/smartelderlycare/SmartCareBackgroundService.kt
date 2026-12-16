package com.c1se34.smartelderlycare

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.core.app.NotificationCompat
import org.json.JSONArray
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

class SmartCareBackgroundService : Service() {

    private var isRunning = false
    private var serverBaseUrl: String = "http://192.168.10.248:8000/api/v1"
    private var authToken: String? = null
    private var workerThread: Thread? = null
    private var isFirstPoll = true
    private var hadActiveEmergency = false
    private var isDoctorSession = false

    companion object {
        const val SERVICE_CHANNEL_ID = "smartcare_service_monitor_channel"
        const val SERVICE_CHANNEL_NAME = "Dịch vụ bảo vệ người cao tuổi trong nền"
        const val SERVICE_NOTIFICATION_ID = 999
        const val ALERT_CHANNEL_ID = "emergency_alerts_v6"
        const val ALERT_CHANNEL_NAME = "Cảnh báo khẩn cấp SmartCare AI"
        private const val PREFS_NAME = "smartcare_bg_prefs"
        private const val KEY_AUTH_TOKEN = "auth_token"
        private const val KEY_SERVER_URL = "server_url"
        private const val KEY_IS_DOCTOR = "is_doctor"
        private const val KEY_NOTIFIED_IDS = "notified_incident_ids"

        @JvmStatic
        fun setDoctorSession(context: Context, isDoctor: Boolean) {
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(KEY_IS_DOCTOR, isDoctor)
                .apply()
            if (isDoctor) {
                NativeNotificationModule.stopAlarm(context)
            }
        }

        @JvmStatic
        fun clearSessionPrefs(context: Context) {
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .remove(KEY_AUTH_TOKEN)
                .remove(KEY_IS_DOCTOR)
                .apply()
        }

        private val notifiedIncidentIds = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
        private val notifLock = Any()

        private fun ensureLoaded(context: Context) {
            if (notifiedIncidentIds.isEmpty()) {
                val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                val savedIds = prefs.getStringSet(KEY_NOTIFIED_IDS, null)
                if (!savedIds.isNullOrEmpty()) {
                    notifiedIncidentIds.addAll(savedIds)
                }
            }
        }

        @JvmStatic
        fun tryClaimIncidentNotification(context: Context, incidentId: String): Boolean {
            val cleanId = incidentId.trim()
            if (cleanId.isEmpty()) return true
            synchronized(notifLock) {
                ensureLoaded(context)
                if (notifiedIncidentIds.contains(cleanId)) {
                    return false
                }
                notifiedIncidentIds.add(cleanId)
                if (notifiedIncidentIds.size > 150) {
                    val trimmed = notifiedIncidentIds.toList().takeLast(100)
                    notifiedIncidentIds.clear()
                    notifiedIncidentIds.addAll(trimmed)
                }
                context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putStringSet(KEY_NOTIFIED_IDS, HashSet(notifiedIncidentIds))
                    .apply()
                return true
            }
        }

        @JvmStatic
        fun markIncidentsSeen(context: Context, ids: Collection<String>) {
            if (ids.isEmpty()) return
            synchronized(notifLock) {
                ensureLoaded(context)
                var changed = false
                for (id in ids) {
                    val cleanId = id.trim()
                    if (cleanId.isNotEmpty() && notifiedIncidentIds.add(cleanId)) {
                        changed = true
                    }
                }
                if (changed) {
                    if (notifiedIncidentIds.size > 150) {
                        val trimmed = notifiedIncidentIds.toList().takeLast(100)
                        notifiedIncidentIds.clear()
                        notifiedIncidentIds.addAll(trimmed)
                    }
                    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                        .edit()
                        .putStringSet(KEY_NOTIFIED_IDS, HashSet(notifiedIncidentIds))
                        .apply()
                }
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createNotificationChannels()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val customUrl = intent?.getStringExtra("SERVER_URL")
        val token = intent?.getStringExtra("AUTH_TOKEN")
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

        if (!customUrl.isNullOrBlank()) {
            serverBaseUrl = customUrl.trim().removeSuffix("/")
            prefs.edit().putString(KEY_SERVER_URL, serverBaseUrl).apply()
        } else {
            val savedUrl = prefs.getString(KEY_SERVER_URL, null)
            if (!savedUrl.isNullOrBlank()) {
                serverBaseUrl = savedUrl
            }
        }

        if (!token.isNullOrBlank()) {
            authToken = token
            prefs.edit().putString(KEY_AUTH_TOKEN, token).apply()
        } else if (authToken.isNullOrBlank()) {
            authToken = prefs.getString(KEY_AUTH_TOKEN, null)
        }

        if (intent?.hasExtra("IS_DOCTOR") == true) {
            isDoctorSession = intent.getBooleanExtra("IS_DOCTOR", false)
            prefs.edit().putBoolean(KEY_IS_DOCTOR, isDoctorSession).apply()
        } else {
            isDoctorSession = prefs.getBoolean(KEY_IS_DOCTOR, false)
        }
        if (isDoctorSession) {
            NativeNotificationModule.stopAlarm(this)
        }

        val savedIds = prefs.getStringSet(KEY_NOTIFIED_IDS, null)
        if (!savedIds.isNullOrEmpty()) {
            markIncidentsSeen(this, savedIds)
            isFirstPoll = false
        }

        // Chạy dưới dạng Foreground Service để duy trì trong nền ngay cả khi thoát app
        val serviceNotification = buildServiceNotification()
        startForeground(SERVICE_NOTIFICATION_ID, serviceNotification)

        if (!isRunning) {
            isRunning = true
            startMonitoringLoop()
        }

        return START_STICKY
    }

    override fun onDestroy() {
        isRunning = false
        workerThread?.interrupt()
        workerThread = null
        super.onDestroy()
    }

    private fun createNotificationChannels() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val notificationManager =
                getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

            // 1. Kênh thường trực chạy nền (yên lặng, không rung)
            val serviceChannel = NotificationChannel(
                SERVICE_CHANNEL_ID,
                SERVICE_CHANNEL_NAME,
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Hệ thống SmartCare AI duy trì giám sát người cao tuổi liên tục trong nền"
                setShowBadge(false)
            }
            notificationManager.createNotificationChannel(serviceChannel)

            // 2. Kênh thông báo thông thường (Lịch khám, Tin nhắn, Cập nhật bệnh án, Pin cạn -> Ting ting nhẹ nhàng)
            val normalSoundUri = android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_NOTIFICATION)
            val normalAudioAttributes = android.media.AudioAttributes.Builder()
                .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .setUsage(android.media.AudioAttributes.USAGE_NOTIFICATION)
                .build()
            val normalChannel = NotificationChannel(
                NativeNotificationModule.CHANNEL_ID,
                NativeNotificationModule.CHANNEL_NAME,
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "Thông báo thông thường: lịch khám, tin nhắn, pin cạn"
                enableLights(true)
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 200, 100, 200)
                setSound(normalSoundUri, normalAudioAttributes)
                lockscreenVisibility = NotificationCompat.VISIBILITY_PUBLIC
            }
            notificationManager.createNotificationChannel(normalChannel)

            // 3. Kênh cảnh báo khẩn cấp (rung mạnh, chuông to, nổi bật trên màn hình)
            val soundUri = android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_ALARM)
                ?: android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_NOTIFICATION)
            val audioAttributes = android.media.AudioAttributes.Builder()
                .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .setUsage(android.media.AudioAttributes.USAGE_ALARM)
                .build()

            val alertChannel = NotificationChannel(
                NativeNotificationModule.EMERGENCY_CHANNEL_ID,
                NativeNotificationModule.EMERGENCY_CHANNEL_NAME,
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "Cảnh báo sự cố té ngã, nhịp tim bất thường và nguy cấp"
                enableLights(true)
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 1000, 400, 1000, 400, 1000, 800)
                setSound(soundUri, audioAttributes)
                lockscreenVisibility = NotificationCompat.VISIBILITY_PUBLIC
                try {
                    setBypassDnd(true)
                } catch (_: Exception) {}
            }
            notificationManager.createNotificationChannel(alertChannel)
        }
    }

    private fun buildServiceNotification(): android.app.Notification {
        val launchIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingIntent = PendingIntent.getActivity(
            this,
            0,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
        )

        val iconRes = try {
            val id = resources.getIdentifier("ic_notification", "drawable", packageName)
            if (id != 0) id else android.R.drawable.ic_dialog_alert
        } catch (_: Exception) {
            android.R.drawable.ic_dialog_alert
        }

        return NotificationCompat.Builder(this, SERVICE_CHANNEL_ID)
            .setSmallIcon(iconRes)
            .setContentTitle("SmartCare AI đang bảo vệ người cao tuổi")
            .setContentText("Đang theo dõi sức khỏe và té ngã")
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setOngoing(false) // Cho phép người dùng vuốt xóa thông báo trên thanh trạng thái
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .build()
    }

    private fun startMonitoringLoop() {
        workerThread = thread(name = "SmartCare-Monitor-Thread", isDaemon = true) {
            while (isRunning) {
                try {
                    pollLatestIncidents()
                } catch (e: Exception) {
                    // Tránh crash nếu mạng tạm thời mất kết nối
                }

                try {
                    Thread.sleep(3500)
                } catch (ie: InterruptedException) {
                    break
                }
            }
        }
    }

    private fun pollLatestIncidents() {
        val token = authToken ?: getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).getString(KEY_AUTH_TOKEN, null)
        // Không thăm dò nếu chưa đăng nhập để chống báo động chéo dữ liệu đa gia đình
        if (token.isNullOrBlank()) {
            return
        }

        val endpoint = if (serverBaseUrl.endsWith("/api/v1")) {
            "$serverBaseUrl/incidents?limit=10"
        } else {
            "$serverBaseUrl/api/v1/incidents?limit=10"
        }

        var conn: HttpURLConnection? = null
        try {
            val url = URL(endpoint)
            conn = (url.openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = 4000
                readTimeout = 4000
                setRequestProperty("Accept", "application/json")
                setRequestProperty("Authorization", "Bearer $token")
            }

            if (conn.responseCode == 401) {
                authToken = null
                getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit().remove(KEY_AUTH_TOKEN).apply()
                return
            }

            if (conn.responseCode == 200) {
                val reader = BufferedReader(InputStreamReader(conn.inputStream, "UTF-8"))
                val responseText = reader.readText()
                reader.close()

                val incidents = JSONArray(responseText)
                val emergencyTypes = setOf(
                    "FALL_DETECTED",
                    "AI_FALL_DETECTED",
                    "CRITICAL_TRIAD",
                    "CARDIO_COLLAPSE",
                    "EXERTION_HYPOXIA",
                    "FEVER_TACHYCARDIA",
                    "HIGH_HEART_RATE",
                    "LOW_HEART_RATE",
                    "SUDDEN_HR_SPIKE",
                    "SUDDEN_HR_DROP",
                    "ARRHYTHMIA_RECURRENT",
                    "ARRHYTHMIA_SUSPECT",
                    "LOW_SPO2",
                    "HIGH_FEVER",
                    "ACOUSTIC_DISTRESS",
                    "SOS_EMERGENCY",
                    "EMERGENCY_SOS",
                    "OUT_OF_RANGE_NO_PHONE"
                )

                val isDoctor = isDoctorSession || getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).getBoolean(KEY_IS_DOCTOR, false)
                var hasActiveEmergency = false

                if (isFirstPoll) {
                    isFirstPoll = false
                    val seenIds = mutableListOf<String>()
                    for (i in 0 until incidents.length()) {
                        val item = incidents.getJSONObject(i)
                        val id = item.optString("id")
                        val isAck = item.optBoolean("is_acknowledged", false)
                        val alertType = item.optString("alert_type", "")
                        val alertLevel = item.optString("alert_level", "LOW")
                        val message = item.optString("message", "Thông báo mới từ SmartCare AI")
                        val isEmergency = !isHighFall(alertType, alertLevel) && !isMildHeartRate(alertType, alertLevel) && (alertType in emergencyTypes || alertLevel == "CRITICAL") &&
                            alertType != "LOW_BATTERY" && alertType != "DEVICE_BATTERY_DEAD"

                        if (id.isNotBlank()) {
                            // Lần đầu tiên khởi chạy chỉ bắn thông báo cho sự kiện mới nhất chưa xử lý (i == 0) nếu chưa bị JS/FCM claim
                            if (i == 0 && !isAck) {
                                if (tryClaimIncidentNotification(this, claimKey(id, alertType, alertLevel))) {
                                    val contactPhone = item.optString("emergency_contact_phone", "").takeIf { it.isNotBlank() }
                                        ?: NativeNotificationModule.DEFAULT_EMERGENCY_PHONE
                                    // Chỉ báo động khẩn cấp (hú còi + rung liên tục + tự gọi) cho thành viên/chủ nhà, bác sĩ chỉ nhận thông báo thường
                                    if (isEmergency && !isDoctor) {
                                        hasActiveEmergency = true
                                        triggerHighPriorityAlarm(id, alertType, alertLevel, message, contactPhone, item.optString("notes", ""))
                                    } else {
                                        triggerRoutineNotification(id, alertType, alertLevel, message, item.optString("notes", ""))
                                    }
                                }
                            } else {
                                seenIds.add(claimKey(id, alertType, alertLevel))
                            }
                        }
                    }
                    markIncidentsSeen(this, seenIds)
                    hadActiveEmergency = hasActiveEmergency
                    return
                }

                // Duyệt qua các thông báo mới chưa từng bắn lên thanh thông báo Android
                val ackedIds = mutableListOf<String>()
                for (i in (incidents.length() - 1) downTo 0) {
                    val item = incidents.getJSONObject(i)
                    val id = item.optString("id")
                    val isAck = item.optBoolean("is_acknowledged", false)
                    val alertType = item.optString("alert_type", "")
                    val alertLevel = item.optString("alert_level", "LOW")
                    val message = item.optString("message", "Thông báo mới từ SmartCare AI")

                    val isEmergency = !isHighFall(alertType, alertLevel) && !isMildHeartRate(alertType, alertLevel) && (alertType in emergencyTypes || alertLevel == "CRITICAL") &&
                        alertType != "LOW_BATTERY" && alertType != "DEVICE_BATTERY_DEAD"

                    if (!isAck && isEmergency && !isDoctor) {
                        hasActiveEmergency = true
                    }

                    if (id.isNotBlank()) {
                        if (!isAck) {
                            if (tryClaimIncidentNotification(this, claimKey(id, alertType, alertLevel))) {
                                val contactPhone = item.optString("emergency_contact_phone", "").takeIf { it.isNotBlank() }
                                    ?: NativeNotificationModule.DEFAULT_EMERGENCY_PHONE
                                // Chỉ báo động khẩn cấp ở máy thành viên/chủ nhà; máy bác sĩ chỉ thông báo thường
                                if (isEmergency && !isDoctor) {
                                    triggerHighPriorityAlarm(id, alertType, alertLevel, message, contactPhone, item.optString("notes", ""))
                                } else {
                                    triggerRoutineNotification(id, alertType, alertLevel, message, item.optString("notes", ""))
                                }
                            }
                        } else {
                            ackedIds.add(claimKey(id, alertType, alertLevel))
                        }
                    }
                }
                markIncidentsSeen(this, ackedIds)

                // Chỉ tắt chuông khi trước đó có sự cố khẩn cấp đang kêu mà nay đã được xử lý hết trên server
                if (hadActiveEmergency && !hasActiveEmergency) {
                    NativeNotificationModule.stopAlarm(this)
                }
                hadActiveEmergency = hasActiveEmergency
            }
        } catch (e: Exception) {
            // Lỗi mạng bình thường khi đang ngắt kết nối
        } finally {
            conn?.disconnect()
        }
    }

    /** Té ngã mức HIGH (nằm sàn 10-14 giây): chỉ thông báo, chưa hú còi và chưa hẹn giờ gọi. */
    private fun isHighFall(alertType: String, alertLevel: String) =
        alertType.contains("FALL_DETECTED") && alertLevel != "CRITICAL"

    /** Nhịp tim vượt ngưỡng nhưng chưa tới mức khẩn cấp: chỉ thông báo (khớp `isMildHeartRateAlert` ở vitalAlertTitle.ts). */
    private fun isMildHeartRate(alertType: String, alertLevel: String) =
        alertLevel != "CRITICAL" && alertType in setOf(
            "HIGH_HEART_RATE", "LOW_HEART_RATE", "SUDDEN_HR_SPIKE", "SUDDEN_HR_DROP", "ARRHYTHMIA_SUSPECT", "ARRHYTHMIA_RECURRENT"
        )

    /** Mức HIGH dùng khóa riêng để khi lên CRITICAL vẫn báo được lần nữa (khớp `claimKey` ở notificationService.ts). */
    private fun claimKey(id: String, alertType: String, alertLevel: String) =
        if (isHighFall(alertType, alertLevel)) "$id:HIGH" else id

    private fun fallLabel(notes: String): String =
        when (Regex("\"person_role\":\\s*\"(\\w+)\"").find(notes)?.groupValues?.get(1)) {
            "elderly" -> "Người cao tuổi té ngã"
            "relative" -> "Người thân té ngã"
            "guest" -> "Khách té ngã"
            else -> "Phát hiện té ngã"
        }

    /** Chờ 15/10/5 giây theo 1/2/3 nguồn đồng thuận như backend; cộng 2 giây để ứng dụng đang mở gọi trước và hủy hẹn giờ này. */
    private fun autoCallDelayMs(alertType: String, notes: String): Long {
        if (!alertType.contains("FALL_DETECTED")) return NativeNotificationModule.DEFAULT_AUTO_CALL_DELAY_MS
        return when (Regex("\"sources_agreed\":\\s*([123])").find(notes)?.groupValues?.get(1)) {
            "3" -> 7000L
            "2" -> 12000L
            else -> 17000L
        }
    }

    /** Tiêu đề cảnh báo sinh hiệu, khớp `alert_title` ở backend. */
    private fun vitalAlertTitle(alertType: String, alertLevel: String, notes: String = ""): String {
        val critical = alertLevel == "CRITICAL"
        val label = when (alertType) {
            "HIGH_HEART_RATE" -> if (critical) "Nhịp tim rất cao" else "Nhịp tim cao"
            "LOW_HEART_RATE" -> if (critical) "Nhịp tim rất thấp" else "Nhịp tim thấp"
            "FALL_DETECTED", "AI_FALL_DETECTED" -> fallLabel(notes)
            "SUDDEN_HR_SPIKE" -> "Nhịp tim tăng đột ngột"
            "SUDDEN_HR_DROP" -> "Nhịp tim giảm đột ngột"
            "ARRHYTHMIA_SUSPECT", "ARRHYTHMIA_RECURRENT" -> "Nhịp tim cao lặp lại"
            "CRITICAL_TRIAD" -> "Sốt, tim nhanh và oxy máu thấp"
            "EXERTION_HYPOXIA" -> "Oxy máu thấp kèm tim nhanh"
            "FEVER_TACHYCARDIA" -> "Sốt kèm tim nhanh"
            "CARDIO_COLLAPSE" -> "Nhịp tim và oxy máu rất thấp"
            "LOW_SPO2" -> "Oxy máu thấp"
            "HIGH_FEVER" -> "Thân nhiệt cao"
            "ACOUSTIC_DISTRESS" -> "Nghe thấy tiếng kêu cứu"
            "OUT_OF_RANGE_NO_PHONE" -> "Vòng đeo ngoài vùng kết nối"
            else -> "Cần kiểm tra cụ"
        }
        return if (critical) "🚨 Khẩn cấp: $label" else "⚠️ $label"
    }

    private fun triggerHighPriorityAlarm(
        incidentId: String,
        alertType: String,
        alertLevel: String,
        message: String,
        emergencyPhone: String = NativeNotificationModule.DEFAULT_EMERGENCY_PHONE,
        notes: String = ""
    ) {
        val title = when {
            alertType == "LOW_BATTERY" -> "🔋 Vòng đeo sắp hết pin"
            else -> vitalAlertTitle(alertType, alertLevel, notes)
        }

        val iconRes = try {
            val id = resources.getIdentifier("ic_notification", "drawable", packageName)
            if (id != 0) id else android.R.drawable.ic_dialog_alert
        } catch (_: Exception) {
            android.R.drawable.ic_dialog_alert
        }

        val notifId = ((System.currentTimeMillis() % 1000000L).toInt() + 2000).let { if (it < 0) -it else it }
        val reqCode = (System.currentTimeMillis() % 100000L).toInt().let { if (it < 0) -it else it }
        NativeNotificationModule.registerActiveNotification(notifId)

        val launchIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra("OPEN_INCIDENT_ID", incidentId)
            putExtra("OPEN_INCIDENT_TYPE", alertType)
        }

        val pendingIntent = PendingIntent.getActivity(
            this,
            reqCode,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
        )

        // DeleteIntent khi người dùng vuốt xóa thông báo cảnh báo -> Dừng rung & chuông
        val dismissIntent = Intent(this, AlarmDismissReceiver::class.java).apply {
            action = "com.c1se34.smartelderlycare.ACTION_DISMISS_ALARM"
        }
        val deletePendingIntent = PendingIntent.getBroadcast(
            this,
            reqCode + 1,
            dismissIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
        )

        // ActionIntent khi người dùng bấm trực tiếp nút "ĐÃ XỬ LÝ (TẮT CHUÔNG)" trên thanh thông báo
        val ackIntent = Intent(this, AlarmDismissReceiver::class.java).apply {
            action = "com.c1se34.smartelderlycare.ACTION_ACKNOWLEDGE_ALARM"
            putExtra("INCIDENT_ID", incidentId)
            putExtra("NOTIFICATION_ID", notifId)
        }
        val ackPendingIntent = PendingIntent.getBroadcast(
            this,
            reqCode + 2,
            ackIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
        )

        val notificationManager =
            getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

        val soundUri = android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_ALARM)
            ?: android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_NOTIFICATION)

        val notification = NotificationCompat.Builder(this, NativeNotificationModule.EMERGENCY_CHANNEL_ID)
            .setSmallIcon(iconRes)
            .setContentTitle(title)
            .setContentText(message)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message))
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setSound(soundUri)
            .setAutoCancel(true)
            .setOngoing(false) // Không ghim thông báo cảnh báo, cho phép xóa
            .setContentIntent(pendingIntent)
            .setDeleteIntent(deletePendingIntent)
            .addAction(
                android.R.drawable.ic_menu_close_clear_cancel,
                "ĐÃ XỬ LÝ (TẮT CHUÔNG)",
                ackPendingIntent
            )

        try {
            notification.setFullScreenIntent(pendingIntent, true)
            notificationManager.notify(notifId, notification.build())
        } catch (se: SecurityException) {
            notification.setFullScreenIntent(null, false)
            notificationManager.notify(notifId, notification.build())
        }

        // Kích hoạt chuông báo động và rung phần cứng tập trung qua NativeNotificationModule
        // Sau 30s reo chuông mà không ai xử lý -> Tự động gọi điện thoại khẩn cấp (không cần mở app)
        NativeNotificationModule.triggerAlarm(
            context = this,
            isCritical = true,
            emergencyPhone = emergencyPhone,
            autoCallDelayMs = autoCallDelayMs(alertType, notes)
        )
    }

    private fun triggerRoutineNotification(
        incidentId: String,
        alertType: String,
        alertLevel: String,
        message: String,
        notes: String = ""
    ) {
        val title = when {
            alertType == "APPOINTMENT_SCHEDULED" -> "🗓️ Lịch khám mới"
            alertType == "APPOINTMENT_REQUESTED" -> "🗓️ Gia đình yêu cầu lịch khám"
            alertType == "APPOINTMENT_CONFIRMED" -> "🗓️ Lịch khám đã được xác nhận"
            alertType == "APPOINTMENT_CANCELLED" -> "🗓️ Lịch khám đã hủy"
            alertType == "APPOINTMENT_RESCHEDULED" -> "🗓️ Lịch khám đã đổi giờ"
            alertType == "APPOINTMENT_COMPLETED" -> "✅ Buổi khám đã hoàn tất"
            alertType == "APPOINTMENT_DELETED" -> "🗓️ Lịch khám đã xóa"
            alertType == "APPOINTMENT_REMINDER" -> "⏰ Sắp đến lịch khám"
            alertType == "PRESCRIPTION_CREATED" -> "💊 Đơn thuốc mới"
            alertType == "PRESCRIPTION_UPDATED" -> "💊 Đơn thuốc đã được sửa"
            alertType == "MEDICATION_REMINDER" -> "💊 Nhắc uống thuốc"
            alertType == "HYDRATION_REMINDER" -> "💧 Nhắc uống nước"
            alertType == "MEDICAL_RECORD_UPDATED" -> "📋 Hồ sơ bệnh án được cập nhật"
            alertType == "DEVICE_CONFIG_UPDATED" -> "⚙️ Ngưỡng cảnh báo đã thay đổi"
            alertType == "DEVICE_BATTERY_DEAD" -> "🪫 Vòng đeo đã hết pin"
            alertType == "LOW_BATTERY" -> "🔋 Vòng đeo sắp hết pin"
            alertType == "DEVICE_OFFLINE" -> "📷 Camera mất kết nối"
            alertType == "DEVICE_DISCONNECTED" -> "🔌 Thiết bị mất kết nối"
            alertType == "ELDERLY_OUT_OF_VIEW" -> "⚠️ Cụ ra khỏi khung hình camera"
            alertType == "STRANGER_DETECTED" -> "⚠️ Có người lạ trước camera"
            alertType == "DEVICE_ONLINE" -> "✅ Camera đã kết nối lại"
            alertType == "HOUSE_INVITE_PENDING" -> "🏠 Lời mời tham gia nhà"
            alertType == "HOUSE_JOIN_REQUEST" -> "🏠 Yêu cầu vào nhà"
            alertType == "HOUSE_JOIN_APPROVED" -> "🏠 Đã được duyệt vào nhà"
            alertType == "HOUSE_JOIN_REJECTED" || alertType == "HOUSE_INVITE_REJECTED" -> "🏠 Phản hồi tham gia nhà"
            alertType.startsWith("HOUSE_") || alertType == "MEMBER_ADDED" -> "🏠 Thành viên gia đình"
            alertType == "SYSTEM_NOTIFICATION" -> "📢 Thông báo từ ban quản trị"
            alertType in setOf(
                "FALL_DETECTED", "AI_FALL_DETECTED", "CRITICAL_TRIAD", "CARDIO_COLLAPSE", "HIGH_HEART_RATE", "LOW_HEART_RATE", "LOW_SPO2", "EXERTION_HYPOXIA",
                "SUDDEN_HR_SPIKE", "SUDDEN_HR_DROP", "ARRHYTHMIA_SUSPECT", "ARRHYTHMIA_RECURRENT"
            ) -> vitalAlertTitle(alertType, alertLevel, notes)
            alertType == "SOS_EMERGENCY" || alertType == "EMERGENCY_SOS" -> "🆘 Có người cần hỗ trợ khẩn cấp"
            else -> "🔔 Thông báo từ SmartCare AI"
        }

        val iconRes = try {
            val id = resources.getIdentifier("ic_notification", "drawable", packageName)
            if (id != 0) id else android.R.drawable.ic_dialog_alert
        } catch (_: Exception) {
            android.R.drawable.ic_dialog_alert
        }

        val notifId = ((System.currentTimeMillis() % 1000000L).toInt() + 3000).let { if (it < 0) -it else it }
        val reqCode = (System.currentTimeMillis() % 100000L).toInt().let { if (it < 0) -it else it }

        val launchIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra("OPEN_INCIDENT_ID", incidentId)
            putExtra("OPEN_INCIDENT_TYPE", alertType)
        }

        val pendingIntent = PendingIntent.getActivity(
            this,
            reqCode,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0)
        )

        val notificationManager =
            getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

        // Dùng âm thanh chuông ting ting thông báo thông thường của điện thoại
        val soundUri = android.media.RingtoneManager.getDefaultUri(android.media.RingtoneManager.TYPE_NOTIFICATION)

        val notification = NotificationCompat.Builder(this, NativeNotificationModule.CHANNEL_ID)
            .setSmallIcon(iconRes)
            .setContentTitle(title)
            .setContentText(message)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setSound(soundUri)
            .setAutoCancel(true)
            .setOngoing(false)
            .setContentIntent(pendingIntent)

        notificationManager.notify(notifId, notification.build())
        // Phát tiếng ting ting nhẹ nhàng của Android, KHÔNG hú còi báo động khẩn cấp
        NativeNotificationModule.playTingTingSound(this)
    }
}
