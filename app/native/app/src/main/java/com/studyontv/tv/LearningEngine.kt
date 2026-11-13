package com.studyontv.tv

import org.json.JSONArray
import org.json.JSONObject
import java.text.Normalizer
import java.util.Calendar
import java.util.UUID
import kotlin.math.ceil
import kotlin.math.min

class LearningEngine(private val store: LocalStore) {
    private fun number(key: String) = store.get(key, "0").toLongOrNull() ?: 0L
    private fun put(key: String, value: Long) = store.set(key, value.toString())

    private fun day() {
        val current = store.startOfToday()
        if (number("usage_day") != current) {
            if (pendingUsageMs > 0) { store.logEvent("usage", JSONObject().put("milliseconds", pendingUsageMs)); pendingUsageMs = 0 }
            put("usage_day", current)
            put("credit_ms", 0)
            put("used_ms", 0)
            // 每天重置时，把"默认免费时长"存入 free_quota_ms（和答题奖励分开记）
            val freeMin = store.config().optLong("dailyFreeMinutes", 0L)
            put("free_quota_ms", freeMin * 60000L)
        }
    }

    private fun weekSlots(config: JSONObject): List<String>? {
        val raw = config.optJSONArray("weekSlots") ?: return null
        if (raw.length() != 7) return null
        val list = (0 until 7).map { raw.optString(it) }
        return list.takeIf { days -> days.all { it.length == 48 && it.all { ch -> ch == '0' || ch == '1' } } }
    }

    /** 周一 = 0 … 周日 = 6；法定节假日可以按周日安排 */
    private fun dayIndex(config: JSONObject, cal: Calendar): Int {
        if (config.optString("holidayMode", "sunday") == "sunday") {
            val holiday = try { HolidayService.isHoliday(DeviceRuntime.appContext, cal) } catch (_: Throwable) { false }
            if (holiday) return 6
        }
        return (cal.get(Calendar.DAY_OF_WEEK) + 5) % 7
    }

    private fun allowedAt(config: JSONObject, cal: Calendar): Boolean {
        if (config.optBoolean("allDay")) return true
        val slots = weekSlots(config) ?: return true
        val minute = cal.get(Calendar.HOUR_OF_DAY) * 60 + cal.get(Calendar.MINUTE)
        return slots[dayIndex(config, cal)].getOrNull(minute / 30) == '1'
    }

    private fun inWindow(config: JSONObject): Boolean = allowedAt(config, Calendar.getInstance())

    private fun nextAvailable(config: JSONObject, tomorrow: Boolean): Long {
        val base = Calendar.getInstance()
        if (tomorrow) {
            base.add(Calendar.DAY_OF_YEAR, 1)
            base.set(Calendar.HOUR_OF_DAY, 0); base.set(Calendar.MINUTE, 0)
        }
        base.set(Calendar.SECOND, 0); base.set(Calendar.MILLISECOND, 0)
        if (config.optBoolean("allDay")) return base.timeInMillis
        val slots = weekSlots(config) ?: return base.timeInMillis
        val now = System.currentTimeMillis()
        for (offset in 0..8) {
            val day = (base.clone() as Calendar).apply {
                add(Calendar.DAY_OF_YEAR, offset)
                set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
            }
            val index = dayIndex(config, day)
            for (slot in 0 until 48) {
                if (slots[index][slot] != '1') continue
                val candidate = (day.clone() as Calendar).apply {
                    set(Calendar.HOUR_OF_DAY, slot / 2); set(Calendar.MINUTE, (slot % 2) * 30)
                }.timeInMillis
                if (candidate > now) return candidate
            }
        }
        return base.timeInMillis
    }

    /**
     * 时段有两种用途（Issue #4）：
     *  allow   —— 只在这段时间内可以使用（原有行为，时段外锁定）
     *  control —— 只在这段时间内需要先答题；时段外完全不管控、不计时（例如白天老人看电视）
     */
    private fun scheduleFree(c: JSONObject): Boolean =
        c.optString("scheduleMode", "allow") == "control" && !c.optBoolean("allDay") && !inWindow(c)

    /**
     * 家长遥控（实时生效，GateService 每秒检查一次）：
     *  unlock —— 临时解锁 N 分钟：不答题、不扣时长，到点自动恢复规则（大人自己看电视）
     *  lock   —— 立即锁定：不论余额与时段都显示锁定页，直到家长解除或到达设定的时间
     * 剩余时间同时记录墙上时间和开机计时：同一次开机内以开机计时为准，孩子改系统时间不能延长解锁。
     */
    @Synchronized
    fun override(): JSONObject? {
        val raw = store.get("remote_override").takeIf { it.isNotEmpty() } ?: return null
        val o = try { JSONObject(raw) } catch (_: Exception) { store.set("remote_override", ""); return null }
        val until = o.optLong("until")
        val mode = o.optString("mode")
        if (mode == "indefinite") return o.put("remainingSeconds", -1) // 无限时，永不过期
        if (until == 0L) return o.put("remainingSeconds", -1)          // 锁定且未设结束时间
        val left = if (o.optInt("boot", -2) == bootCount()) o.optLong("untilElapsed") - android.os.SystemClock.elapsedRealtime()
            else until - System.currentTimeMillis()
        if (left <= 0) {
            store.set("remote_override", "")
            store.logEvent("remote", JSONObject().put("action", "expired").put("mode", o.optString("mode")))
            return null
        }
        return o.put("remainingSeconds", (left + 999) / 1000)
    }

    @Synchronized
    fun remote(action: String, minutes: Int, source: String): JSONObject {
        when (action) {
            "cancel" -> store.set("remote_override", "")
            "indefinite" -> {
                // 无限时解锁：管控完全关闭，直到家长手动取消
                store.set("remote_override", JSONObject().put("mode", "indefinite").put("minutes", 0)
                    .put("at", System.currentTimeMillis()).put("source", source).put("boot", bootCount())
                    .put("until", 0L).put("untilElapsed", 0L).toString())
            }
            "unlock", "lock" -> {
                require(action == "lock" || minutes in 1..24 * 60) { "解锁时长需要 1 分钟到 24 小时" }
                require(minutes in 0..7 * 24 * 60) { "锁定时长不正确" }
                val ms = minutes * 60000L
                store.set("remote_override", JSONObject().put("mode", action).put("minutes", minutes)
                    .put("at", System.currentTimeMillis()).put("source", source).put("boot", bootCount())
                    .put("until", if (ms == 0L) 0L else System.currentTimeMillis() + ms)
                    .put("untilElapsed", if (ms == 0L) 0L else android.os.SystemClock.elapsedRealtime() + ms).toString())
            }
            else -> throw IllegalArgumentException("未知操作")
        }
        flushUsage()
        store.logEvent("remote", JSONObject().put("action", action).put("minutes", minutes).put("source", source))
        return status()
    }

    private fun bootCount(): Int = try {
        android.provider.Settings.Global.getInt(DeviceRuntime.appContext.contentResolver, "boot_count", -1)
    } catch (_: Throwable) { -1 }

    private fun freeNow(c: JSONObject): Boolean {
        val o = override()
        if (o != null) return o.optString("mode") in listOf("unlock", "indefinite")
        return scheduleFree(c)
    }

    @Synchronized
    fun status(): JSONObject {
        day()
        val c = store.config()
        val flow = challengeEnabled(c)
        val remaining = number("credit_ms")
        val used = number("used_ms")
        val rounds = store.roundsDoneToday()
        val attempts = if (flow) store.challengeAttemptsToday() else 0
        val maxAttempts = maxAttempts(c)
        val o = override()
        val free = freeNow(c)
        val freeQuota = number("free_quota_ms")
        val activePhase = active()?.optString("phase").orEmpty()
        val pendingRound = activePhase.isNotEmpty()
        val capMs = if (flow) maxDailyMs(c) else c.getLong("dailyMinutes") * 60000
        val reason = when {
            o?.optString("mode") == "lock" -> "locked"
            free -> ""
            freeQuota > 0 -> ""   // 每日默认免费时长还有余额，放行
            used >= capMs -> "quota"
            c.optString("scheduleMode", "allow") != "control" && !inWindow(c) -> "schedule"
            flow && attempts >= maxAttempts && remaining <= 0 && !pendingRound -> "challenge_attempts"
            // 已达组数上限：用完最后一组的奖励时间再锁，但不再允许继续答题卷得更多时间
            !flow && rounds >= c.getInt("roundsPerDay") && remaining <= 0 -> "rounds"
            !flow && rounds >= c.getInt("roundsPerDay") -> ""   // 达组但还有剩余时间，用完才锁
            remaining > 0 -> ""
            else -> "timeup"
        }
        val nextAt = if (reason == "locked") o?.optLong("until") ?: 0L
            else if (reason in listOf("quota", "rounds", "schedule", "challenge_attempts")) nextAvailable(c, reason != "schedule") else 0L
        val result = JSONObject().put("remainingSeconds", remaining / 1000).put("usedMinutes", used / 60000.0)
            .put("extraPool", number("extra_pool")).put("wrongProgress", number("wrong_progress"))
            .put("nextAvailableAt", nextAt).put("free", free)
            .put("freeQuotaSeconds", freeQuota / 1000)
            .put("roundsDoneToday", rounds).put("reason", reason).put("override", o ?: JSONObject.NULL).put("awaitingReview", active()?.has("pendingReview") == true)
        if (flow) result.put("challenge", challengeState(c, attempts, maxAttempts))
        return result
    }

    private var pendingUsageMs = 0L

    /** 每秒调用一次。余额每次都持久化，但“使用记录”事件攒到 30 秒再写一条，避免一天写入上万行 */
    @Synchronized
    fun consume(milliseconds: Long) {
        day()
        if (freeNow(store.config())) { flushUsage(); return }   // 自由时段不扣时长
        // 每日默认免费时长：先消耗，耗完才扣答题奖励
        val freeQuotaNow = number("free_quota_ms")
        if (freeQuotaNow > 0) {
            val freeConsumed = milliseconds.coerceIn(0, freeQuotaNow)
            put("free_quota_ms", freeQuotaNow - freeConsumed)
            put("used_ms", number("used_ms") + freeConsumed)
            flushUsage(); return
        }
        val config = store.config()
        val capMs = (if (challengeEnabled(config)) maxDailyMs(config) else config.getLong("dailyMinutes") * 60000)
        val amount = min(milliseconds.coerceIn(0, 5000), min(number("credit_ms"),
            (capMs - number("used_ms")).coerceAtLeast(0)))
        if (amount <= 0) { flushUsage(); return }
        val db = store.writableDatabase
        db.beginTransaction()
        try {
            put("credit_ms", number("credit_ms") - amount)
            put("used_ms", number("used_ms") + amount)
            pendingUsageMs += amount
            if (pendingUsageMs >= 30000 || number("credit_ms") <= 0) flushUsage()
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }

    @Synchronized
    fun flushUsage() {
        if (pendingUsageMs <= 0) return
        store.logEvent("usage", JSONObject().put("milliseconds", pendingUsageMs))
        pendingUsageMs = 0
    }

    private fun active(): JSONObject? = store.get("active_round").takeIf { it.isNotEmpty() }?.let { JSONObject(it) }

    private fun nextQuestion(round: JSONObject) {
        val config = store.config()
        fun scope(key: String): List<String> {
            val array = config.optJSONArray(key) ?: return emptyList()
            return (0 until array.length()).map { array.optString(it) }.filter { it.isNotEmpty() }
        }
        val subjects = scope("quizSubjects")
        val levels = scope("quizLevels")
        val all = store.questions(limit = 5000, spaced = config.optBoolean("spacedRepetitionEnabled"))
        val bank = JSONArray()
        for (i in 0 until all.length()) {
            val item = all.getJSONObject(i)
            if (subjects.isNotEmpty() && item.optString("subject") !in subjects) continue
            if (levels.isNotEmpty() && item.optString("level") !in levels) continue
            bank.put(item)
        }
        require(bank.length() > 0) {
            if (subjects.isNotEmpty() || levels.isNotEmpty()) "当前答题范围没有题目，请检查题库的科目 / 年级或调整答题范围" else "题库为空，请由家长添加题目"
        }
        val last = round.optJSONObject("question")?.optString("id")
        var question = bank.getJSONObject(0)
        for (i in 0 until bank.length()) {
            if (bank.getJSONObject(i).optString("id") != last) { question = bank.getJSONObject(i); break }
        }
        round.put("question", question).put("nonce", UUID.randomUUID().toString())
        val extraEnabled = round.optJSONObject("rules")?.optBoolean("extraEnabled", true) ?: true
        round.put("extra", if (round.optString("mode") == "practice") number("extra_pool") > 0
            else extraEnabled && round.optInt("answered") >= round.getInt("target"))
    }

    private fun publicRound(round: JSONObject): JSONObject {
        val copy = JSONObject(round.toString())
        val question = copy.getJSONObject("question")
        listOf("k", "answers", "correctIndices", "tip", "modelAnswer", "rubric").forEach { question.remove(it) }
        listOf("rules", "qids", "answers", "wrongQueue", "retryPending", "retryStarted").forEach { copy.remove(it) }
        return copy.put("extraPool", number("extra_pool")).put("status", status())
    }

    @Synchronized
    fun start(input: JSONObject = JSONObject()): JSONObject {
        val config = store.config()
        if (config.optBoolean("challengeFlowEnabled", false)) return startChallengeFlow(input, config)
        return startLegacy()
    }

    private fun startLegacy(): JSONObject {
        val st = status()
        val c = store.config()
        if (st.getString("reason") == "locked") return JSONObject().put("blocked", "locked").put("status", st)
        if (st.optBoolean("free") && c.getString("playMode") != "practice")
            return JSONObject().put("free", true).put("status", st)
        val feedbackId = store.get("review_feedback")
        val feedback = feedbackId.takeIf { it.isNotEmpty() }?.let { store.review(it) }
        if (feedback?.optString("state") == "graded") return JSONObject().put("reviewed", true).put("status", st)
            .put("reviewId", feedbackId).put("score", feedback.getDouble("score"))
            .put("feedback", feedback.optString("feedback")).put("result", feedback.getJSONObject("result"))
        if (c.getString("playMode") != "practice" && st.getString("reason") in listOf("quota", "rounds", "schedule"))
            return JSONObject().put("blocked", st.getString("reason")).put("status", st)
        if (st.optLong("remainingSeconds") > 0 && c.getString("playMode") != "practice")
            return JSONObject().put("watching", true).put("status", st)
        var round = active()
        if (round?.has("pendingReview") == true) return JSONObject().put("pending", true).put("reviewId", round.getString("pendingReview")).put("status", st)
        if (round != null && round.optInt("answered") == 0 && round.getJSONObject("rules").optInt("version") != c.optInt("version")) round = null
        if (round == null || round.optString("mode") != c.getString("playMode")) {
            round = JSONObject().put("id", UUID.randomUUID().toString()).put("mode", c.getString("playMode"))
                .put("target", c.getInt("questionsPerRound")).put("answered", 0).put("correct", 0)
                .put("streak", 0).put("earnedMs", 0).put("rules", c)
            nextQuestion(round)
            store.set("active_round", round.toString())
        }
        return publicRound(round)
    }

    @Synchronized
    fun acknowledgeReview(id: String): JSONObject {
        if (store.get("review_feedback") == id) store.set("review_feedback", "")
        return JSONObject().put("ok", true).put("status", status())
    }

    /** 孩子不想继续等 AI/家长批改时，放弃这道题的批改并进入下一题。 */
    @Synchronized
    fun skipPending(): JSONObject {
        val round = active() ?: return JSONObject().put("error", "round_missing")
        val id = round.optString("pendingReview")
        if (id.isEmpty()) return JSONObject().put("pending", false).put("status", status())
        store.review(id)?.let {
            it.put("state", "skipped").put("feedback", "孩子选择先跳过，等待家长处理").put("skippedAt", System.currentTimeMillis())
            store.saveReview(it)
        }
        round.remove("pendingReview")
        nextQuestion(round)
        store.set("active_round", round.toString())
        store.logEvent("review_skipped", JSONObject().put("id", id))
        Diag.warn("Quiz", "review skipped id=$id")
        return publicRound(round)
    }

    @Synchronized
    fun grade(reviewId: String, score: Double, feedback: String, source: String): JSONObject {
        require(score.isFinite() && score in 0.0..100.0) { "分数需要在 0–100 之间" }
        val review = store.review(reviewId) ?: throw IllegalArgumentException("待批题目不存在")
        require(review.getString("state") != "skipped") { "这道题已被跳过，不再批改" }
        if (review.getString("state") == "graded") return review
        val settings = JSONObject(store.get("grading_settings", "{}"))
        val threshold = settings.optDouble("passScore", 60.0)
        val db = store.writableDatabase
        db.beginTransaction()
        try {
            val quality = when { score < threshold -> 1; score >= 90 -> 5; score >= 75 -> 4; else -> 3 }
            val result = answer(review.getJSONObject("input"), score >= threshold, quality)
            require(!result.has("error") && !result.has("blocked")) { "当前任务暂不可结算，请在可用时段重试" }
            review.put("state", "graded").put("score", score).put("feedback", feedback.take(5000))
                .put("source", source).put("gradedAt", System.currentTimeMillis()).put("result", result)
            store.saveReview(review)
            store.set("review_feedback", reviewId)
            store.logEvent("review_graded", JSONObject().put("id", reviewId).put("score", score).put("source", source))
            db.setTransactionSuccessful()
            return review
        } finally { db.endTransaction() }
    }

    private fun normalize(value: String): String = Normalizer.normalize(value.trim(), Normalizer.Form.NFKC)
        .lowercase(java.util.Locale.ROOT).replace(Regex("\\s+"), " ")

    @Synchronized
    fun answer(input: JSONObject, verdict: Boolean? = null, quality: Int? = null): JSONObject {
        val round = active() ?: return JSONObject().put("error", "round_missing")
        return when {
            round.optString("flow") == "learn" -> answerLearn(input)
            round.optString("phase") == "retry" -> answerRetry(input)
            round.optString("flow") == "challenge" -> answerChallenge(input)
            else -> answerLegacy(input, verdict, quality)
        }
    }

    private fun answerLegacy(input: JSONObject, verdict: Boolean? = null, quality: Int? = null): JSONObject {
        day()
        val last = store.get("last_answer")
        if (verdict == null && last.isNotEmpty()) {
            val cached = JSONObject(last)
            if (cached.optString("nonce") == input.optString("nonce")) return cached.getJSONObject("result")
        }
        val round = active() ?: return JSONObject().put("error", "round_missing")
        if (verdict == null && round.has("pendingReview")) return JSONObject().put("pending", true).put("reviewId", round.getString("pendingReview")).put("status", status())
        require(input.getString("roundId") == round.getString("id") && input.getString("nonce") == round.getString("nonce")) { "题目已更新，请重新加载" }
        val st = status()
        if (verdict == null && round.getString("mode") != "practice" && st.getString("reason") in listOf("schedule", "quota", "rounds"))
            return JSONObject().put("blocked", st.getString("reason"))
        val question = round.getJSONObject("question")
        val type = question.optString("type", "single")
        if (verdict == null && (type == "subjective" || input.optString("drawing").isNotEmpty())) {
            require(input.optString("text").isNotBlank() || input.optString("drawing").isNotEmpty()) { "请先作答" }
            val drawing = input.optString("drawing")
            require(drawing.isEmpty() || (drawing.startsWith("data:image/png;base64,") && drawing.length <= 2000000)) { "手写图片格式不正确或过大" }
            val id = UUID.randomUUID().toString()
            val review = JSONObject().put("id", id).put("state", "pending").put("ts", System.currentTimeMillis())
                .put("question", question).put("input", input).put("feedback", "等待批改")
            val db = store.writableDatabase
            db.beginTransaction()
            try {
                store.saveReview(review)
                round.put("pendingReview", id)
                store.set("active_round", round.toString())
                store.logEvent("review_submitted", JSONObject().put("id", id))
                db.setTransactionSuccessful()
            } finally { db.endTransaction() }
            return JSONObject().put("pending", true).put("reviewId", id).put("status", status())
        }
        val expected = if (type == "multiple") question.getJSONArray("correctIndices") else JSONArray().put(question.optInt("k"))
        fun indices(array: JSONArray): Set<Int> = (0 until array.length()).map { array.getInt(it) }.toSet()
        val correct = if (verdict != null) verdict else if (type == "text") {
            val value = normalize(input.optString("text"))
            val accepted = question.getJSONArray("answers")
            value.isNotEmpty() && (0 until accepted.length()).any { normalize(accepted.getString(it)) == value }
        } else {
            val selections = input.getJSONArray("selections")
            require(selections.length() > 0 && (0 until selections.length()).all { selections.getInt(it) in 0 until question.getJSONArray("a").length() }) { "请选择有效答案" }
            indices(expected) == indices(selections)
        }
        val db = store.writableDatabase
        db.beginTransaction()
        try {
            round.remove("pendingReview")
            val rules = round.getJSONObject("rules")
            val wasExtra = round.optBoolean("extra")
            val mode = round.getString("mode")
            if (!correct && rules.optBoolean("extraEnabled")) {
                var wrong = number("wrong_progress") + 1
                if (wrong >= rules.getInt("wrongThreshold")) {
                    val extra = rules.getLong("extraQuestions")
                    put("extra_pool", number("extra_pool") + extra)
                    wrong -= rules.getInt("wrongThreshold")
                    store.logEvent("extra_added", JSONObject().put("count", extra))
                }
                put("wrong_progress", wrong)
            }
            if (correct && wasExtra && number("extra_pool") > 0) put("extra_pool", number("extra_pool") - 1)
            if (mode == "streak" && !correct && !wasExtra) round.put("earnedMs", 0)
            if (!wasExtra || mode == "practice") {
                round.put("answered", round.getInt("answered") + 1)
                if (correct) round.put("correct", round.getInt("correct") + 1)
                round.put("streak", if (correct) round.getInt("streak") + 1 else 0)
                if (correct && rules.optBoolean("difficultyRewardEnabled")) {
                    val minutes = rules.getJSONObject("difficultyRewards").getDouble(question.optInt("difficulty", 2).toString())
                    round.put("earnedMs", round.getLong("earnedMs") + (minutes * 60000).toLong())
                }
            }
            store.recordProgress(question.getString("id"), quality ?: if (correct) 4 else 1)
            store.logEvent("answer", JSONObject().put("qid", question.getString("id")).put("correct", correct)
                .put("difficulty", question.optInt("difficulty", 2)).put("extra", wasExtra).put("mode", mode))
            val baseDone = if (mode == "streak") round.getInt("streak") >= round.getInt("target")
                else round.getInt("answered") >= round.getInt("target")
            val passed = mode == "streak" || round.getInt("correct") >= ceil(round.getInt("target") * rules.getDouble("passRatio")).toInt()
            val extraEnabled = rules.optBoolean("extraEnabled", true)
            val finished = mode != "practice" && baseDone && (!passed || !extraEnabled || number("extra_pool") == 0L)
            val result = JSONObject().put("correct", correct).put("correctIndices", if (type == "text") JSONArray() else expected)
                .put("answerText", if (type == "text") question.getJSONArray("answers").getString(0) else "")
                .put("correctTexts", if (type == "text") copyStrings(question.optJSONArray("answers")) else optionTexts(question.optJSONArray("a") ?: JSONArray(), expected))
                .put("userTexts", if (type == "text") JSONArray().put(input.optString("text").trim()) else optionTexts(question.optJSONArray("a") ?: JSONArray(), input.optJSONArray("selections") ?: JSONArray()))
                .put("userText", if (type == "text") input.optString("text") else "")
                .put("tip", question.optString("tip")).put("finished", finished).put("passed", finished && passed)
            if (finished) {
                var grant = 0L
                if (passed) {
                    val requested = if (rules.optBoolean("difficultyRewardEnabled")) round.getLong("earnedMs") else rules.getLong("sessionMinutes") * 60000
                    val budget = store.config().getLong("dailyMinutes") * 60000 - number("used_ms") - number("credit_ms")
                    grant = min(requested, budget.coerceAtLeast(0))
                    put("credit_ms", number("credit_ms") + grant)
                    store.logEvent("quiz_pass", JSONObject().put("roundId", round.getString("id")).put("minutes", grant / 60000.0))
                }
                store.logEvent("quiz", JSONObject().put("native", true).put("total", round.getInt("answered"))
                    .put("correct", round.getInt("correct")).put("passed", passed))
                store.set("active_round", "")
                result.put("rewardMinutes", grant / 60000.0)
            } else {
                if (mode == "streak" && !baseDone) round.put("extra", false)
                nextQuestion(round)
                if (mode == "streak" && !baseDone) round.put("extra", false)
                if (mode == "practice") round.put("extra", number("extra_pool") > 0)
                store.set("active_round", round.toString())
                result.put("next", publicRound(round))
            }
            result.put("status", status())
            store.set("last_answer", JSONObject().put("nonce", input.getString("nonce")).put("result", result).toString())
            db.setTransactionSuccessful()
            return result
        } finally { db.endTransaction() }
    }

    // ---------------------------------------------------------------------
    // 挑战使用时间：学习 → 挑战 → 错题继续挑战 → 发放奖励
    // ---------------------------------------------------------------------

    private data class Evaluation(
        val correct: Boolean,
        val correctIndices: JSONArray,
        val correctTexts: JSONArray,
        val userTexts: JSONArray,
        val userText: String
    )

    @Synchronized
    fun wrongBook(limit: Int = 200): JSONArray = store.wrongQuestions("pending", null, null, limit)

    /** 退出当前学习/错题挑战：学习组丢弃；错题挑战放弃本轮奖励，错题保留，可下次重新挑战。 */
    @Synchronized
    fun abandonLearning(): JSONObject {
        val round = active() ?: return JSONObject().put("ok", true).put("abandoned", false).put("status", status())
        val flow = round.optString("flow")
        if (flow == "learn") {
            val studied = round.optInt("studied", 1)
            store.set("active_round", "")
            store.set("learn_set", "")
            store.logEvent("learning_abandoned", JSONObject().put("studied", studied)
                .put("tierMinutes", round.optInt("tierMinutes")))
            return JSONObject().put("ok", true).put("abandoned", true).put("kind", "learning").put("status", status())
        }
        if (flow == "challenge" && round.optString("phase") == "retry") {
            val wrong = round.optJSONArray("wrongQueue")?.length() ?: 0
            val timing = logChallengeAttempt(round, "abandoned", System.currentTimeMillis())
            store.set("active_round", "")
            store.logEvent("challenge_abandoned", JSONObject().put("tierMinutes", round.optInt("tierMinutes"))
                .put("wrong", wrong).put("retryRound", round.optInt("retryRound", 1)))
            return JSONObject().put("ok", true).put("abandoned", true).put("kind", "retry")
                .put("wrongRemaining", wrong).put("status", status())
                .put("durationMs", timing.optLong("durationMs"))
                .put("mainDurationMs", timing.optLong("mainDurationMs"))
                .put("retryDurationMs", timing.optLong("retryDurationMs"))
        }
        return JSONObject().put("ok", true).put("abandoned", false).put("status", status())
    }

    @Synchronized
    fun startRetry(): JSONObject {
        val round = active() ?: return JSONObject().put("error", "round_missing")
        require(round.optString("phase") == "retry") { "当前没有待清错题" }
        if (round.optBoolean("retryStarted", false) && round.has("question")) return publicRetry(round, status())
        val queue = round.optJSONArray("wrongQueue") ?: JSONArray()
        if (queue.length() == 0) {
            return if (round.optInt("correct") >= round.optInt("target")) finishRetry(round) else failRetry(round)
        }
        round.put("retryRound", 1)
        round.put("retryPending", JSONArray(queue.toString()))
        if (round.optLong("retryStartedAt", 0L) <= 0L) round.put("retryStartedAt", System.currentTimeMillis())
        round.put("retryStarted", true)
        val first = nextRetryQuestion(round) ?: return failRetry(round)
        round.put("question", first).put("nonce", UUID.randomUUID().toString())
        store.set("active_round", round.toString())
        return publicRetry(round, status())
    }

    /** 家长在错题本手动清题：若正好是本轮待清错题，等同孩子答对；清空后立即结算奖励。 */
    @Synchronized
    fun clearWrongFromParent(qid: String): JSONObject {
        val round = active()
        if (round != null && round.optString("phase") == "retry") {
            removeWrong(round, qid)
            removeRetryPending(round, qid)
            store.clearWrong(qid, round.optString("id"))
            if ((round.optJSONArray("wrongQueue")?.length() ?: 0) == 0) return finishRetry(round)
            store.set("active_round", round.toString())
        } else {
            store.clearWrong(qid, "")
        }
        return JSONObject().put("ok", true).put("status", status())
    }

    private fun challengeEnabled(c: JSONObject) = c.optBoolean("challengeFlowEnabled", false)

    private fun tierMinutes(c: JSONObject): List<Int> {
        val raw = c.optJSONArray("challengeTiersMinutes") ?: return listOf(10, 15, 20, 25, 30)
        val values = (0 until raw.length()).mapNotNull { index ->
            raw.optInt(index, 0).takeIf { it in 1..120 }
        }.distinct().sorted()
        return if (values.isEmpty()) listOf(10, 15, 20, 25, 30) else values
    }

    private fun maxAttempts(c: JSONObject) = c.optInt("challengeMaxAttemptsPerDay", 3).coerceIn(1, 20)
    private fun maxAttemptsPerTier(c: JSONObject) = c.optInt("challengeMaxAttemptsPerTier", 2).coerceIn(1, 20)
    private fun maxRetryRounds(c: JSONObject) = c.optInt("wrongRetryMaxRounds", 0).coerceIn(0, 100)
    private fun tierQuestionCounts(c: JSONObject): Map<Int, Int> {
        val raw = c.optJSONObject("challengeTierQuestions") ?: JSONObject()
        return tierMinutes(c).associateWith { minutes -> raw.optInt(minutes.toString(), minutes).coerceIn(1, 100) }
    }
    private fun questionCountForTier(c: JSONObject, tier: Int): Int = tierQuestionCounts(c)[tier] ?: tier
    private fun maxDailyRewardMinutes(c: JSONObject): Int = tierMinutes(c).sortedDescending()
        .flatMap { minutes -> List(maxAttemptsPerTier(c)) { minutes } }
        .take(maxAttempts(c)).sum()
    private fun maxDailyMs(c: JSONObject) = maxDailyRewardMinutes(c).toLong() * 60000L
    private fun tvDevice() = BuildConfig.FLAVOR == "tv"

    private fun scopeList(c: JSONObject, key: String): List<String> {
        val array = c.optJSONArray(key) ?: return emptyList()
        return (0 until array.length()).mapNotNull { index -> array.optString(index).takeIf { it.isNotEmpty() } }
    }

    private fun jsonStrings(values: List<String>): JSONArray {
        val array = JSONArray()
        values.forEach { array.put(it) }
        return array
    }

    private fun scopedPool(c: JSONObject): List<JSONObject> {
        val subjects = scopeList(c, "quizSubjects")
        val levels = scopeList(c, "quizLevels")
        val all = store.questions(limit = 5000)
        val pool = ArrayList<JSONObject>()
        for (index in 0 until all.length()) {
            val question = all.getJSONObject(index)
            val type = question.optString("type", "single")
            if (type == "subjective") continue
            if (tvDevice() && type == "text") continue
            if (subjects.isNotEmpty() && question.optString("subject") !in subjects) continue
            if (levels.isNotEmpty() && question.optString("level") !in levels) continue
            pool.add(question)
        }
        return pool
    }

    private fun rotationScopeKey(c: JSONObject): String {
        val subjects = scopeList(c, "quizSubjects").sorted().joinToString(",")
        val levels = scopeList(c, "quizLevels").sorted().joinToString(",")
        return "rotation|$subjects|$levels|" + if (tvDevice()) "tv" else "std"
    }

    /**
     * 轮换出题：同一答题范围内优先使用“最久未使用”的题。
     * 所有未使用题（lastUsed=0）会排在已使用题之前，因此题库中每道题至少出现一次后才开始重复。
     * 进度保存在 kv 中，跨天继续；新增题自动以 0 进入队列，暂停题自然消失。
     */
    private fun nextRotationQuestions(c: JSONObject, count: Int): List<JSONObject>? {
        val pool = scopedPool(c)
        if (pool.size < count) return null
        val key = rotationScopeKey(c)
        val state = try { JSONObject(store.get(key, "{}")) } catch (_: Exception) { JSONObject() }
        val rawUsed = state.optJSONObject("lastUsed") ?: JSONObject()
        val used = JSONObject()
        for (question in pool) {
            val id = question.getString("id")
            used.put(id, rawUsed.optLong(id, 0L))
        }
        val ordered = pool.shuffled().sortedBy { used.optLong(it.getString("id"), 0L) }
        val picked = ordered.take(count)
        var seq = state.optLong("seq", 0L)
        for (question in picked) {
            seq++
            used.put(question.getString("id"), seq)
        }
        store.set(key, JSONObject().put("seq", seq).put("lastUsed", used)
            .put("updatedAt", System.currentTimeMillis()).toString())
        return picked
    }

    private fun challengeState(c: JSONObject, attempts: Int, max: Int): JSONObject {
        val active = active()
        val pool = store.countEligible(scopeList(c, "quizSubjects"), scopeList(c, "quizLevels"), tvDevice())
        val perTierLimit = maxAttemptsPerTier(c)
        val counts = store.challengeAttemptsTodayByTier()
        val questions = tierQuestionCounts(c)
        val tiers = JSONArray()
        tierMinutes(c).forEach { minutes ->
            val count = questions[minutes] ?: minutes
            val enough = pool >= count
            val tierAttempts = counts[minutes] ?: 0
            val reason = when {
                !enough -> "questions"
                attempts >= max -> "attempts"
                tierAttempts >= perTierLimit -> "tier_attempts"
                else -> ""
            }
            tiers.put(JSONObject().put("minutes", minutes).put("questions", count)
                .put("attemptsToday", tierAttempts).put("maxAttempts", perTierLimit)
                .put("remaining", (perTierLimit - tierAttempts).coerceAtLeast(0))
                .put("available", enough && attempts < max && tierAttempts < perTierLimit)
                .put("learnAvailable", enough)
                .put("reason", reason))
        }
        val set = learnSet()
        val setInfo = if (set != null && set.optLong("day") == store.startOfToday()) {
            JSONObject().put("tierMinutes", set.optInt("tierMinutes"))
                .put("count", set.optJSONArray("qids")?.length() ?: 0)
                .put("completed", set.optBoolean("completed", false))
        } else JSONObject.NULL
        val today = store.challengeSummary(store.startOfToday(), Long.MAX_VALUE)
        return JSONObject().put("enabled", true).put("tiers", tiers)
            .put("attemptsToday", attempts).put("maxAttempts", max)
            .put("maxAttemptsPerTier", perTierLimit)
            .put("maxDailyMinutes", maxDailyRewardMinutes(c))
            .put("todayUsedMs", today.optLong("totalMs"))
            .put("todayAvgMs", today.optLong("avgMs"))
            .put("todayPassed", today.optInt("passed"))
            .put("phase", active?.optString("phase").orEmpty())
            .put("tierMinutes", active?.optInt("tierMinutes", 0) ?: 0)
            .put("pendingRewardMinutes", (active?.optLong("pendingRewardMs", 0L) ?: 0L) / 60000.0)
            .put("wrongRemaining", active?.optJSONArray("wrongQueue")?.length() ?: store.pendingWrongCount())
            .put("learnSet", setInfo)
    }

    private fun learnSet(): JSONObject? {
        val raw = store.get("learn_set").takeIf { it.isNotEmpty() } ?: return null
        return try { JSONObject(raw) } catch (e: Exception) { null }
    }

    private fun validLearnSet(c: JSONObject, tier: Int): JSONObject? {
        val set = learnSet() ?: return null
        if (set.optLong("day") != store.startOfToday()) return null
        if (set.optInt("tierMinutes") != tier) return null
        val qids = set.optJSONArray("qids") ?: return null
        if (qids.length() != questionCountForTier(c, tier)) return null
        val savedSubjects = (set.optJSONArray("subjects") ?: JSONArray()).let { array ->
            (0 until array.length()).map { array.optString(it) }.toSet()
        }
        val savedLevels = (set.optJSONArray("levels") ?: JSONArray()).let { array ->
            (0 until array.length()).map { array.optString(it) }.toSet()
        }
        if (savedSubjects != scopeList(c, "quizSubjects").toSet()) return null
        if (savedLevels != scopeList(c, "quizLevels").toSet()) return null
        for (index in 0 until qids.length()) if (store.questionById(qids.optString(index)) == null) return null
        return set
    }

    private fun startChallengeFlow(input: JSONObject, c: JSONObject): JSONObject {
        val st = status()
        val active = active()
        if (active != null) {
            when (active.optString("phase")) {
                "retry" -> return if (active.optBoolean("retryStarted", false) && active.has("question")) publicRetry(active, st) else startRetry()
                "learning" -> return publicLearn(active, st)
                "question" -> if (active.optString("flow") == "challenge") return publicChallenge(active, st)
            }
        }
        if (st.getString("reason") == "locked") return JSONObject().put("blocked", "locked").put("status", st)
        if (st.optBoolean("free")) return JSONObject().put("free", true).put("status", st)
        if (st.getString("reason") in listOf("quota", "schedule")) return JSONObject().put("blocked", st.getString("reason")).put("status", st)
        val flow = input.optString("flow")
        val tier = input.optInt("tierMinutes", 0)
        if (flow != "learn" && flow != "challenge") return JSONObject().put("home", true).put("status", st)
        if (tier !in tierMinutes(c)) return JSONObject().put("blocked", "tier_required").put("status", st)
        return if (flow == "learn") startLearning(c, tier)
        else startChallenge(c, tier, input.optBoolean("useLearnSet", false))
    }

    private fun startLearning(c: JSONObject, tier: Int): JSONObject {
        val pool = scopedPool(c)
        val questions = questionCountForTier(c, tier)
        if (pool.size < questions) return JSONObject().put("blocked", "tier_unavailable")
            .put("message", "题库不足 $questions 题，请减少档位题量或调整答题范围").put("status", status())
        val picked = nextRotationQuestions(c, questions) ?: return JSONObject().put("blocked", "tier_unavailable")
            .put("message", "题库不足 $questions 题，请减少档位题量或调整答题范围").put("status", status())
        val qids = JSONArray()
        picked.forEach { qids.put(it.getString("id")) }
        store.set("learn_set", JSONObject().put("day", store.startOfToday()).put("tierMinutes", tier)
            .put("questionCount", questions)
            .put("qids", qids).put("subjects", jsonStrings(scopeList(c, "quizSubjects")))
            .put("levels", jsonStrings(scopeList(c, "quizLevels")))
            .put("completed", false).put("createdAt", System.currentTimeMillis()).toString())
        val round = JSONObject().put("id", UUID.randomUUID().toString())
            .put("flow", "learn").put("phase", "learning").put("tierMinutes", tier).put("target", questions)
            .put("answered", 0).put("correct", 0).put("cursor", 0).put("studied", 1).put("qids", qids)
            .put("rules", c).put("source", "learn").put("nonce", UUID.randomUUID().toString())
        val first = nextRoundQuestion(round) ?: return JSONObject().put("blocked", "tier_unavailable").put("status", status())
        round.put("question", first)
        store.set("active_round", round.toString())
        return publicLearn(round, status())
    }

    private fun startChallenge(c: JSONObject, tier: Int, useLearnSet: Boolean): JSONObject {
        if (store.challengeAttemptsToday() >= maxAttempts(c)) {
            return JSONObject().put("blocked", "challenge_attempts").put("status", status())
        }
        if (store.challengeAttemptsToday(tier) >= maxAttemptsPerTier(c)) {
            return JSONObject().put("blocked", "tier_attempts")
                .put("message", "本档位今日已挑战 ${maxAttemptsPerTier(c)} 次，请选择其他档位").put("status", status())
        }
        val set = if (useLearnSet) validLearnSet(c, tier) else null
        if (c.optBoolean("requireLearning", false)) {
            val completed = validLearnSet(c, tier)?.optBoolean("completed", false) == true
            if (!completed) return JSONObject().put("blocked", "learning_required")
                .put("message", "请先完成本档位的学习").put("status", status())
        }
        val pool = scopedPool(c)
        val questions = questionCountForTier(c, tier)
        if (set == null && pool.size < questions) return JSONObject().put("blocked", "tier_unavailable")
            .put("message", "题库不足 $questions 题，请减少档位题量或调整答题范围").put("status", status())
        val qids = JSONArray()
        val source: String
        if (set != null) {
            val saved = set.getJSONArray("qids")
            val ids = (0 until questions).map { saved.optString(it) }.shuffled()
            ids.forEach { qids.put(it) }
            source = "learn"
        } else {
            val picked = nextRotationQuestions(c, questions) ?: return JSONObject().put("blocked", "tier_unavailable")
                .put("message", "题库不足 $questions 题，请减少档位题量或调整答题范围").put("status", status())
            picked.forEach { qids.put(it.getString("id")) }
            source = "direct"
        }
        val round = JSONObject().put("id", UUID.randomUUID().toString())
            .put("flow", "challenge").put("phase", "question").put("tierMinutes", tier)
            .put("target", questions).put("questionCount", questions)
            .put("startedAt", System.currentTimeMillis())
            .put("answered", 0).put("correct", 0).put("cursor", 0).put("qids", qids)
            .put("answers", JSONArray()).put("wrongQueue", JSONArray())
            .put("retryRound", 0).put("retryStarted", false)
            .put("pendingRewardMs", tier.toLong() * 60000L)
            .put("rules", c).put("source", source).put("learnSetUsed", set != null)
            .put("nonce", UUID.randomUUID().toString())
        val first = nextRoundQuestion(round) ?: return JSONObject().put("blocked", "tier_unavailable").put("status", status())
        round.put("question", first)
        store.set("active_round", round.toString())
        return publicChallenge(round, status())
    }

    private fun nextRoundQuestion(round: JSONObject): JSONObject? {
        val qids = round.optJSONArray("qids") ?: return null
        var cursor = round.optInt("cursor", 0)
        while (cursor < qids.length()) {
            val qid = qids.optString(cursor)
            cursor++
            val question = store.questionById(qid)
            if (question != null) {
                round.put("cursor", cursor)
                return question
            }
        }
        round.put("cursor", cursor)
        return null
    }

    private fun publicQuestion(question: JSONObject): JSONObject {
        val copy = JSONObject(question.toString())
        listOf("k", "answers", "correctIndices", "tip", "modelAnswer", "rubric").forEach { copy.remove(it) }
        return copy
    }

    @Synchronized
    fun nextLearning(): JSONObject {
        val round = active() ?: return JSONObject().put("error", "round_missing")
        require(round.optString("flow") == "learn") { "当前不是学习模式" }
        val next = nextRoundQuestion(round)
        if (next == null) {
            val studied = round.optInt("studied", 1)
            val set = learnSet()
            if (set != null) { set.put("completed", true); store.set("learn_set", set.toString()) }
            store.logEvent("learning_session", JSONObject().put("tierMinutes", round.optInt("tierMinutes"))
                .put("total", studied).put("studied", studied))
            store.set("active_round", "")
            return JSONObject().put("finished", true)
                .put("summary", JSONObject().put("total", studied).put("studied", studied)
                    .put("tierMinutes", round.optInt("tierMinutes")))
                .put("status", status())
        }
        round.put("studied", round.optInt("studied", 1) + 1)
        round.put("question", next).put("nonce", UUID.randomUUID().toString())
        store.set("active_round", round.toString())
        return publicLearn(round, status())
    }

    private fun studyQuestion(question: JSONObject): JSONObject {
        val copy = JSONObject(question.toString())
        copy.put("correctIndices", expectedIndices(question))
        copy.put("correctTexts", correctTexts(question))
        if (question.optString("type", "single") == "text") {
            copy.put("answers", question.optJSONArray("answers") ?: JSONArray())
        }
        return copy
    }

    private fun publicLearn(round: JSONObject, st: JSONObject): JSONObject {
        val copy = JSONObject(round.toString())
        listOf("rules", "qids", "answers", "wrongQueue", "retryPending", "retryStarted").forEach { copy.remove(it) }
        copy.put("question", studyQuestion(round.getJSONObject("question")))
        val studied = round.optInt("studied", round.optInt("answered", 0) + 1)
        return copy.put("flow", "learn").put("phase", "learning")
            .put("studied", studied).put("index", studied).put("total", round.optInt("target"))
            .put("tierMinutes", round.optInt("tierMinutes")).put("status", st)
    }

    private fun publicChallenge(round: JSONObject, st: JSONObject): JSONObject {
        val copy = publicRound(round)
        copy.remove("correct")
        return copy.put("flow", "challenge").put("phase", "question")
            .put("index", round.optInt("answered") + 1).put("total", round.optInt("target"))
            .put("tierMinutes", round.optInt("tierMinutes"))
            .put("pendingRewardMinutes", round.optLong("pendingRewardMs", 0L) / 60000.0)
            .put("status", st)
    }

    private fun publicRetry(round: JSONObject, st: JSONObject): JSONObject {
        return JSONObject().put("flow", "retry").put("phase", "retry")
            .put("roundId", round.optString("id")).put("nonce", round.optString("nonce"))
            .put("retryRound", round.optInt("retryRound", 1))
            .put("remaining", round.optJSONArray("wrongQueue")?.length() ?: 0)
            .put("tierMinutes", round.optInt("tierMinutes"))
            .put("pendingRewardMinutes", round.optLong("pendingRewardMs", 0L) / 60000.0)
            .put("question", publicQuestion(round.getJSONObject("question")))
            .put("status", st)
    }

    private fun evaluate(question: JSONObject, input: JSONObject): Evaluation {
        val type = question.optString("type", "single")
        if (type == "text") {
            val value = normalize(input.optString("text"))
            val accepted = question.optJSONArray("answers") ?: JSONArray()
            val correct = value.isNotEmpty() && (0 until accepted.length()).any { normalize(accepted.optString(it)) == value }
            return Evaluation(correct, JSONArray(), copyStrings(accepted),
                JSONArray().put(input.optString("text").trim()), input.optString("text"))
        }
        val options = question.optJSONArray("a") ?: JSONArray()
        val expected = expectedIndices(question)
        val selections = input.optJSONArray("selections") ?: JSONArray()
        require(selections.length() > 0 && (0 until selections.length()).all { selections.optInt(it) in 0 until options.length() }) { "请选择有效答案" }
        val expectedSet = (0 until expected.length()).map { expected.optInt(it) }.toSet()
        val selectedSet = (0 until selections.length()).map { selections.optInt(it) }.toSet()
        return Evaluation(expectedSet == selectedSet, expected, optionTexts(options, expected),
            optionTexts(options, selections), "")
    }

    private fun expectedIndices(question: JSONObject): JSONArray =
        if (question.optString("type", "single") == "multiple") {
            question.optJSONArray("correctIndices") ?: JSONArray()
        } else JSONArray().put(question.optInt("k", 0))

    private fun optionTexts(options: JSONArray, indices: JSONArray): JSONArray {
        val out = JSONArray()
        for (index in 0 until indices.length()) {
            val position = indices.optInt(index, -1)
            if (position in 0 until options.length()) out.put(options.optString(position))
        }
        return out
    }

    private fun copyStrings(source: JSONArray?): JSONArray {
        val out = JSONArray()
        if (source != null) for (index in 0 until source.length()) out.put(source.optString(index))
        return out
    }

    private fun correctTexts(question: JSONObject): JSONArray = when (question.optString("type", "single")) {
        "text" -> copyStrings(question.optJSONArray("answers"))
        "subjective" -> JSONArray().put(question.optString("modelAnswer"))
        "boolean" -> JSONArray().put(if (question.optInt("k", 0) == 0) "正确" else "错误")
        else -> optionTexts(question.optJSONArray("a") ?: JSONArray(), expectedIndices(question))
    }

    private fun answerJson(input: JSONObject): String = JSONObject()
        .put("selections", input.optJSONArray("selections") ?: JSONArray())
        .put("text", input.optString("text")).toString()

    private fun updateAnswer(round: JSONObject, qid: String, correct: Boolean, input: JSONObject) {
        val answers = round.optJSONArray("answers") ?: JSONArray().also { round.put("answers", it) }
        var existing: JSONObject? = null
        for (index in 0 until answers.length()) {
            val item = answers.optJSONObject(index)
            if (item != null && item.optString("qid") == qid) { existing = item; break }
        }
        val entry = existing ?: JSONObject().put("qid", qid)
        entry.put("correct", correct)
            .put("selections", input.optJSONArray("selections") ?: JSONArray())
            .put("text", input.optString("text"))
        if (existing == null) answers.put(entry)
    }

    private fun addWrong(round: JSONObject, qid: String) {
        val queue = round.optJSONArray("wrongQueue") ?: JSONArray().also { round.put("wrongQueue", it) }
        for (index in 0 until queue.length()) if (queue.optString(index) == qid) return
        queue.put(qid)
    }

    private fun removeWrong(round: JSONObject, qid: String) {
        val queue = round.optJSONArray("wrongQueue") ?: return
        val next = JSONArray()
        for (index in 0 until queue.length()) {
            val value = queue.optString(index)
            if (value != qid) next.put(value)
        }
        round.put("wrongQueue", next)
    }

    private fun removeRetryPending(round: JSONObject, qid: String) {
        val pending = round.optJSONArray("retryPending") ?: return
        val next = JSONArray()
        for (index in 0 until pending.length()) {
            val value = pending.optString(index)
            if (value != qid) next.put(value)
        }
        round.put("retryPending", next)
    }

    private fun nextRetryQuestion(round: JSONObject): JSONObject? {
        val pending = round.optJSONArray("retryPending") ?: return null
        while (pending.length() > 0) {
            val qid = pending.optString(0)
            pending.remove(0)
            val question = store.questionById(qid)
            if (question != null) {
                round.put("retryPending", pending)
                return question
            }
            removeWrong(round, qid)
            store.clearWrong(qid, round.optString("id"))
        }
        round.put("retryPending", pending)
        return null
    }

    private fun wrongEntries(round: JSONObject): JSONArray {
        val out = JSONArray()
        val queue = round.optJSONArray("wrongQueue") ?: JSONArray()
        val answers = round.optJSONArray("answers") ?: JSONArray()
        for (index in 0 until queue.length()) {
            val qid = queue.optString(index)
            val question = store.questionById(qid, enabledOnly = false) ?: continue
            var answer: JSONObject? = null
            for (answerIndex in 0 until answers.length()) {
                val item = answers.optJSONObject(answerIndex)
                if (item != null && item.optString("qid") == qid) { answer = item; break }
            }
            val selections = answer?.optJSONArray("selections") ?: JSONArray()
            val text = answer?.optString("text").orEmpty()
            out.put(JSONObject().put("id", qid).put("q", question.optString("q"))
                .put("type", question.optString("type", "single"))
                .put("subject", question.optString("subject")).put("level", question.optString("level"))
                .put("difficulty", question.optInt("difficulty", 2))
                .put("correctTexts", correctTexts(question))
                .put("userTexts", if (text.isNotBlank()) JSONArray().put(text)
                    else optionTexts(question.optJSONArray("a") ?: JSONArray(), selections))
                .put("userText", text).put("tip", question.optString("tip")))
        }
        return out
    }

    private fun grantReward(round: JSONObject): Long {
        val grant = round.optInt("tierMinutes").toLong() * 60000L
        if (grant <= 0) return 0
        put("credit_ms", number("credit_ms") + grant)
        store.logEvent("quiz_pass", JSONObject().put("roundId", round.optString("id"))
            .put("minutes", grant / 60000.0).put("tierMinutes", round.optInt("tierMinutes"))
            .put("flow", "challenge"))
        return grant
    }

    private fun challengeTiming(round: JSONObject, finishedAt: Long): JSONObject {
        val startedAt = round.optLong("startedAt", finishedAt)
        val main = round.optLong("mainDurationMs", (finishedAt - startedAt).coerceAtLeast(0L)).coerceAtLeast(0L)
        val retryStart = round.optLong("retryStartedAt", 0L)
        val retry = if (retryStart > 0L) (finishedAt - retryStart).coerceAtLeast(0L) else 0L
        return JSONObject().put("startedAt", startedAt).put("finishedAt", finishedAt)
            .put("mainDurationMs", main).put("retryDurationMs", retry).put("durationMs", main + retry)
    }

    private fun logChallengeAttempt(round: JSONObject, status: String, finishedAt: Long): JSONObject {
        val timing = challengeTiming(round, finishedAt)
        store.logEvent("challenge_attempt", JSONObject()
            .put("roundId", round.optString("id"))
            .put("status", status)
            .put("startedAt", timing.optLong("startedAt"))
            .put("finishedAt", finishedAt)
            .put("durationMs", timing.optLong("durationMs"))
            .put("mainDurationMs", timing.optLong("mainDurationMs"))
            .put("retryDurationMs", timing.optLong("retryDurationMs"))
            .put("tierMinutes", round.optInt("tierMinutes"))
            .put("target", round.optInt("target"))
            .put("answered", round.optInt("answered"))
            .put("correct", round.optInt("correct"))
            .put("retryRound", round.optInt("retryRound", 0))
            .put("source", round.optString("source"))
            .put("learnSetUsed", round.optBoolean("learnSetUsed", false)))
        return timing
    }

    private fun finishRetry(round: JSONObject): JSONObject {
        val grant = grantReward(round)
        val timing = logChallengeAttempt(round, "retry_passed", System.currentTimeMillis())
        store.set("active_round", "")
        return JSONObject().put("ok", true).put("cleared", true)
            .put("rewardMinutes", grant / 60000.0).put("status", status())
            .put("durationMs", timing.optLong("durationMs"))
            .put("mainDurationMs", timing.optLong("mainDurationMs"))
            .put("retryDurationMs", timing.optLong("retryDurationMs"))
    }

    private fun failRetry(round: JSONObject): JSONObject {
        val wrong = wrongEntries(round)
        val timing = logChallengeAttempt(round, "failed", System.currentTimeMillis())
        store.logEvent("challenge_fail", JSONObject().put("roundId", round.optString("id"))
            .put("tierMinutes", round.optInt("tierMinutes")).put("wrong", wrong.length()))
        store.set("active_round", "")
        return JSONObject().put("ok", true).put("failed", true)
            .put("wrong", wrong).put("status", status())
            .put("durationMs", timing.optLong("durationMs"))
            .put("mainDurationMs", timing.optLong("mainDurationMs"))
            .put("retryDurationMs", timing.optLong("retryDurationMs"))
    }

    private fun answerLearn(input: JSONObject): JSONObject {
        val round = active() ?: return JSONObject().put("error", "round_missing")
        require(input.optString("roundId") == round.optString("id") && input.optString("nonce") == round.optString("nonce")) { "题目已更新，请重新加载" }
        val question = round.getJSONObject("question")
        val evaluation = evaluate(question, input)
        val qid = question.optString("id")
        val answered = round.optInt("answered") + 1
        val correct = round.optInt("correct") + if (evaluation.correct) 1 else 0
        val db = store.writableDatabase
        db.beginTransaction()
        try {
            round.put("answered", answered).put("correct", correct)
            if (!evaluation.correct) store.recordWrong(qid, round.optString("id"), "learning", answerJson(input))
            store.recordProgress(qid, if (evaluation.correct) 4 else 1)
            store.logEvent("answer", JSONObject().put("qid", qid).put("correct", evaluation.correct)
                .put("flow", "learn").put("tierMinutes", round.optInt("tierMinutes")))
            val result = JSONObject().put("correct", evaluation.correct)
                .put("correctIndices", evaluation.correctIndices)
                .put("correctTexts", evaluation.correctTexts)
                .put("userTexts", evaluation.userTexts).put("userText", evaluation.userText)
                .put("answerTexts", evaluation.correctTexts)
                .put("tip", question.optString("tip"))
            val finished = answered >= round.optInt("target")
            val next = if (finished) null else nextRoundQuestion(round)
            if (finished || next == null) {
                val set = learnSet()
                if (set != null) { set.put("completed", true); store.set("learn_set", set.toString()) }
                store.logEvent("learning_session", JSONObject().put("tierMinutes", round.optInt("tierMinutes"))
                    .put("total", answered).put("correct", correct))
                store.set("active_round", "")
                result.put("finished", true).put("summary", JSONObject().put("total", answered)
                    .put("correct", correct).put("tierMinutes", round.optInt("tierMinutes")))
            } else {
                round.put("question", next).put("nonce", UUID.randomUUID().toString())
                store.set("active_round", round.toString())
                result.put("finished", false).put("next", publicRound(round))
            }
            result.put("status", status())
            db.setTransactionSuccessful()
            return result
        } finally { db.endTransaction() }
    }

    private fun answerChallenge(input: JSONObject): JSONObject {
        val round = active() ?: return JSONObject().put("error", "round_missing")
        require(input.optString("roundId") == round.optString("id") && input.optString("nonce") == round.optString("nonce")) { "题目已更新，请重新加载" }
        val question = round.getJSONObject("question")
        val evaluation = evaluate(question, input)
        val qid = question.optString("id")
        val answered = round.optInt("answered") + 1
        val correct = round.optInt("correct") + if (evaluation.correct) 1 else 0
        val db = store.writableDatabase
        db.beginTransaction()
        try {
            round.put("answered", answered).put("correct", correct)
            updateAnswer(round, qid, evaluation.correct, input)
            if (!evaluation.correct) {
                store.recordWrong(qid, round.optString("id"), "challenge", answerJson(input))
                addWrong(round, qid)
            }
            store.recordProgress(qid, if (evaluation.correct) 4 else 1)
            store.logEvent("answer", JSONObject().put("qid", qid).put("correct", evaluation.correct)
                .put("flow", "challenge").put("tierMinutes", round.optInt("tierMinutes")))
            val next = if (answered >= round.optInt("target")) null else nextRoundQuestion(round)
            if (next != null) {
                round.put("question", next).put("nonce", UUID.randomUUID().toString())
                store.set("active_round", round.toString())
                val nextState = publicChallenge(round, status())
                db.setTransactionSuccessful()
                return JSONObject().put("saved", true).put("finished", false)
                    .put("next", nextState).put("status", nextState.optJSONObject("status"))
            }
            val target = round.optInt("target")
            val allCorrect = correct == target
            val finishedAt = System.currentTimeMillis()
            val mainDuration = (finishedAt - round.optLong("startedAt", finishedAt)).coerceAtLeast(0L)
            round.put("mainFinishedAt", finishedAt).put("mainDurationMs", mainDuration)
            store.logEvent("challenge_submit", JSONObject().put("roundId", round.optString("id"))
                .put("tierMinutes", round.optInt("tierMinutes")).put("total", answered)
                .put("correct", correct).put("allCorrect", allCorrect).put("durationMs", mainDuration))
            if (allCorrect) {
                val grant = grantReward(round)
                val timing = logChallengeAttempt(round, "passed", finishedAt)
                store.set("active_round", "")
                val result = JSONObject().put("finished", true).put("allCorrect", true)
                    .put("rewardMinutes", grant / 60000.0)
                    .put("durationMs", timing.optLong("durationMs"))
                    .put("mainDurationMs", timing.optLong("mainDurationMs"))
                    .put("retryDurationMs", 0L)
                    .put("summary", JSONObject().put("total", answered).put("correct", correct)
                        .put("tierMinutes", round.optInt("tierMinutes")).put("wrong", JSONArray()))
                    .put("status", status())
                db.setTransactionSuccessful()
                return result
            }
            round.put("phase", "retry").put("retryRound", 0).put("retryStarted", false)
                .put("pendingRewardMs", round.optInt("tierMinutes").toLong() * 60000L)
            store.set("active_round", round.toString())
            val result = JSONObject().put("finished", true).put("allCorrect", false)
                .put("summary", JSONObject().put("total", answered).put("correct", correct)
                    .put("tierMinutes", round.optInt("tierMinutes")).put("wrong", wrongEntries(round)))
                .put("phase", "retry").put("pendingRewardMinutes", round.optInt("tierMinutes"))
                .put("durationMs", mainDuration).put("mainDurationMs", mainDuration).put("retryDurationMs", 0L)
                .put("status", status())
            db.setTransactionSuccessful()
            return result
        } finally { db.endTransaction() }
    }

    private fun answerRetry(input: JSONObject): JSONObject {
        val round = active() ?: return JSONObject().put("error", "round_missing")
        require(round.optString("phase") == "retry") { "当前没有待清错题" }
        require(input.optString("roundId") == round.optString("id") && input.optString("nonce") == round.optString("nonce")) { "题目已更新，请重新加载" }
        val question = round.getJSONObject("question")
        val evaluation = evaluate(question, input)
        val qid = question.optString("id")
        val showTip = (round.optJSONObject("rules") ?: store.config()).optBoolean("wrongRetryShowTip", true)
        val db = store.writableDatabase
        db.beginTransaction()
        try {
            updateAnswer(round, qid, evaluation.correct, input)
            store.recordProgress(qid, if (evaluation.correct) 4 else 1)
            store.logEvent("answer", JSONObject().put("qid", qid).put("correct", evaluation.correct)
                .put("flow", "retry").put("tierMinutes", round.optInt("tierMinutes")))
            if (evaluation.correct) {
                removeWrong(round, qid)
                store.clearWrong(qid, round.optString("id"))
            } else {
                store.updateWrongAnswer(qid, answerJson(input))
            }
            if ((round.optJSONArray("wrongQueue")?.length() ?: 0) == 0) {
                val result = finishRetry(round)
                db.setTransactionSuccessful()
                return result.put("correct", evaluation.correct)
                    .put("correctIndices", evaluation.correctIndices)
                    .put("correctTexts", evaluation.correctTexts)
                    .put("userTexts", evaluation.userTexts).put("userText", evaluation.userText)
                    .put("tip", if (showTip) question.optString("tip") else "")
            }
            val next = nextRetryQuestion(round)
            if (next != null) {
                round.put("question", next).put("nonce", UUID.randomUUID().toString())
                store.set("active_round", round.toString())
                val result = JSONObject().put("correct", evaluation.correct)
                    .put("correctIndices", evaluation.correctIndices)
                    .put("correctTexts", evaluation.correctTexts)
                    .put("userTexts", evaluation.userTexts).put("userText", evaluation.userText)
                    .put("tip", if (showTip) question.optString("tip") else "").put("finished", false)
                    .put("retryRound", round.optInt("retryRound", 1))
                    .put("remaining", round.optJSONArray("wrongQueue")?.length() ?: 0)
                    .put("roundId", round.optString("id")).put("nonce", round.optString("nonce"))
                    .put("question", publicQuestion(next)).put("status", status())
                db.setTransactionSuccessful()
                return result
            }
            val retryRound = round.optInt("retryRound", 1)
            val rules = round.optJSONObject("rules") ?: store.config()
            val retryLimit = maxRetryRounds(rules)
            if (retryLimit > 0 && retryRound >= retryLimit) {
                val result = failRetry(round)
                db.setTransactionSuccessful()
                return result.put("correct", evaluation.correct)
                    .put("correctTexts", evaluation.correctTexts)
                    .put("userTexts", evaluation.userTexts).put("userText", evaluation.userText)
            }
            round.put("retryRound", retryRound + 1)
            round.put("retryPending", JSONArray((round.optJSONArray("wrongQueue") ?: JSONArray()).toString()))
            val start = nextRetryQuestion(round)
            if (start == null) {
                val result = finishRetry(round)
                db.setTransactionSuccessful()
                return result.put("correct", evaluation.correct)
            }
            round.put("question", start).put("nonce", UUID.randomUUID().toString())
            store.set("active_round", round.toString())
            val result = JSONObject().put("correct", evaluation.correct)
                .put("correctIndices", evaluation.correctIndices)
                .put("correctTexts", evaluation.correctTexts)
                .put("userTexts", evaluation.userTexts).put("userText", evaluation.userText)
                .put("tip", question.optString("tip")).put("finished", false)
                .put("retryRound", retryRound + 1)
                .put("remaining", round.optJSONArray("wrongQueue")?.length() ?: 0)
                .put("roundId", round.optString("id")).put("nonce", round.optString("nonce"))
                .put("question", publicQuestion(start)).put("status", status())
            db.setTransactionSuccessful()
            return result
        } finally { db.endTransaction() }
    }
}
