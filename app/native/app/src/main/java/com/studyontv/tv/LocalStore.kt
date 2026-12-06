package com.studyontv.tv

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar
import java.util.UUID
import java.io.File

class LocalStore(context: Context) : SQLiteOpenHelper(context, "studyontv.db", null, 7) {
    private val appContext = context.applicationContext
    companion object {
        val DEFAULT_PRAISE = listOf("太棒了！", "答对啦！", "完全正确！", "真厉害！", "好样的，继续保持！", "漂亮！你越来越熟练了")
        val DEFAULT_ENCOURAGE = listOf("没关系，记住正确答案就好", "差一点点，下一题加油！", "错误也是学习的一部分", "别灰心，再接再厉！")
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE questions(id TEXT PRIMARY KEY, subject TEXT, level TEXT, difficulty INTEGER, stem TEXT NOT NULL, options TEXT NOT NULL, answer INTEGER NOT NULL, tip TEXT, enabled INTEGER DEFAULT 1, created_at INTEGER, details TEXT)")
        db.execSQL("CREATE TABLE kv(k TEXT PRIMARY KEY, v TEXT)")
        db.execSQL("CREATE TABLE events(id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT, payload TEXT, ts INTEGER)")
        db.execSQL("CREATE INDEX idx_events_ts ON events(ts)")
        createReviews(db)
        createProgress(db)
        createWrongQuestions(db)
        createEnglish(db)
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 2) db.execSQL("ALTER TABLE questions ADD COLUMN details TEXT")
        if (oldVersion < 3) createReviews(db)
        if (oldVersion < 4) createProgress(db)
        if (oldVersion < 5) compactUsage(db)
        if (oldVersion < 6) createWrongQuestions(db)
        if (oldVersion < 7) createEnglish(db)
    }

    private fun createEnglish(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE english_texts(id TEXT PRIMARY KEY, title TEXT NOT NULL, grade TEXT, unit TEXT, content TEXT NOT NULL, translation TEXT, sentences TEXT, enabled INTEGER DEFAULT 1, created_at INTEGER)")
        db.execSQL("CREATE TABLE english_progress(text_id TEXT NOT NULL, mode TEXT NOT NULL, scope TEXT NOT NULL, sentence_index INTEGER NOT NULL, attempts INTEGER DEFAULT 0, completed INTEGER DEFAULT 0, updated_at INTEGER, PRIMARY KEY(text_id, mode, scope, sentence_index))")
        db.execSQL("CREATE TABLE english_recordings(id TEXT PRIMARY KEY, text_id TEXT NOT NULL, mode TEXT NOT NULL, scope TEXT NOT NULL, sentence_index INTEGER, file_name TEXT NOT NULL, duration_ms INTEGER, size INTEGER, parent_review TEXT, created_at INTEGER)")
        db.execSQL("CREATE INDEX idx_english_recordings_text ON english_recordings(text_id)")
    }

    private fun createWrongQuestions(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE wrong_questions(qid TEXT PRIMARY KEY, round_id TEXT, source TEXT, wrong_count INTEGER DEFAULT 1, last_wrong_at INTEGER, cleared_at INTEGER, cleared_round TEXT, last_answer TEXT)")
        db.execSQL("CREATE INDEX idx_wrong_cleared ON wrong_questions(cleared_at)")
    }

    /**
     * 旧版本每秒写一条 usage 事件，一天可达上万行，导致 /api/state、成长记录越来越慢（Issue #2：后台加载卡）。
     * 升级时按小时合并成一条。
     */
    private fun compactUsage(db: SQLiteDatabase) {
        val buckets = LinkedHashMap<Long, Long>()
        db.rawQuery("SELECT payload,ts FROM events WHERE type='usage'", null).use { c ->
            while (c.moveToNext()) {
                val ms = try { JSONObject(c.getString(0)).optLong("milliseconds") } catch (_: Exception) { 0L }
                val hour = c.getLong(1) / 3600000 * 3600000
                buckets[hour] = (buckets[hour] ?: 0L) + ms
            }
        }
        db.beginTransaction()
        try {
            db.execSQL("DELETE FROM events WHERE type='usage'")
            buckets.forEach { (hour, ms) ->
                if (ms > 0) db.execSQL("INSERT INTO events(type,payload,ts) VALUES(?,?,?)", arrayOf("usage", JSONObject().put("milliseconds", ms).toString(), hour))
            }
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }

    private fun createProgress(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE question_progress(qid TEXT PRIMARY KEY, repetitions INTEGER NOT NULL, interval_days INTEGER NOT NULL, ease REAL NOT NULL, due_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)")
        db.execSQL("CREATE INDEX idx_question_due ON question_progress(due_at)")
    }

    fun recordProgress(id: String, quality: Int) {
        var repetitions = 0
        var interval = 0L
        var ease = 2.5
        readableDatabase.rawQuery("SELECT repetitions,interval_days,ease FROM question_progress WHERE qid=?", arrayOf(id)).use {
            if (it.moveToFirst()) { repetitions = it.getInt(0); interval = it.getLong(1); ease = it.getDouble(2) }
        }
        val q = quality.coerceIn(0, 5)
        val now = System.currentTimeMillis()
        val next = if (q < 3) { repetitions = 0; interval = 0; now + 10 * 60 * 1000 } else {
            repetitions++
            interval = when (repetitions) { 1 -> 1; 2 -> 6; else -> kotlin.math.round(interval * ease).toLong().coerceIn(1, 36500) }
            now + interval * 86400000L
        }
        ease = (ease + 0.1 - (5 - q) * (0.08 + (5 - q) * 0.02)).coerceAtLeast(1.3)
        writableDatabase.insertWithOnConflict("question_progress", null, ContentValues().apply {
            put("qid", id); put("repetitions", repetitions); put("interval_days", interval); put("ease", ease)
            put("due_at", next); put("updated_at", now)
        }, SQLiteDatabase.CONFLICT_REPLACE)
    }

    /** 记录一道错题；同一题再次答错会累加次数并重新进入待清状态。 */
    fun recordWrong(qid: String, roundId: String, source: String, lastAnswer: String) {
        val previous = readableDatabase.rawQuery("SELECT wrong_count FROM wrong_questions WHERE qid=?", arrayOf(qid)).use {
            if (it.moveToFirst()) it.getInt(0) else 0
        }
        writableDatabase.insertWithOnConflict("wrong_questions", null, ContentValues().apply {
            put("qid", qid); put("round_id", roundId); put("source", source)
            put("wrong_count", previous + 1); put("last_wrong_at", System.currentTimeMillis())
            put("last_answer", lastAnswer)
        }, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun clearWrong(qid: String, roundId: String) {
        writableDatabase.update("wrong_questions", ContentValues().apply {
            put("cleared_at", System.currentTimeMillis()); put("cleared_round", roundId)
        }, "qid=? AND cleared_at IS NULL", arrayOf(qid))
    }

    fun updateWrongAnswer(qid: String, lastAnswer: String) {
        writableDatabase.update("wrong_questions", ContentValues().apply {
            put("last_answer", lastAnswer); put("last_wrong_at", System.currentTimeMillis())
        }, "qid=? AND cleared_at IS NULL", arrayOf(qid))
    }

    fun clearWrongs(qids: List<String>, roundId: String) {
        if (qids.isEmpty()) return
        val db = writableDatabase
        val now = System.currentTimeMillis()
        db.beginTransaction()
        try {
            qids.forEach { qid ->
                db.update("wrong_questions", ContentValues().apply {
                    put("cleared_at", now); put("cleared_round", roundId)
                }, "qid=? AND cleared_at IS NULL", arrayOf(qid))
            }
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }

    fun pendingWrongCount(): Int = readableDatabase.rawQuery("SELECT COUNT(*) FROM wrong_questions WHERE cleared_at IS NULL", null).use {
        if (it.moveToFirst()) it.getInt(0) else 0
    }

    fun challengeAttemptsToday(tier: Int? = null): Int {
        if (tier == null) {
            return readableDatabase.rawQuery("SELECT COUNT(*) FROM events WHERE type='challenge_submit' AND ts>=?",
                arrayOf(startOfToday().toString())).use { if (it.moveToFirst()) it.getInt(0) else 0 }
        }
        var count = 0
        readableDatabase.rawQuery("SELECT payload FROM events WHERE type='challenge_submit' AND ts>=?",
            arrayOf(startOfToday().toString())).use { cursor ->
            while (cursor.moveToNext()) {
                val payload = try { JSONObject(cursor.getString(0)) } catch (_: Exception) { JSONObject() }
                if (payload.optInt("tierMinutes", 0) == tier) count++
            }
        }
        return count
    }

    fun challengeAttemptsTodayByTier(): Map<Int, Int> {
        val counts = HashMap<Int, Int>()
        readableDatabase.rawQuery("SELECT payload FROM events WHERE type='challenge_submit' AND ts>=?",
            arrayOf(startOfToday().toString())).use { cursor ->
            while (cursor.moveToNext()) {
                val payload = try { JSONObject(cursor.getString(0)) } catch (_: Exception) { JSONObject() }
                val tier = payload.optInt("tierMinutes", 0)
                if (tier > 0) counts[tier] = (counts[tier] ?: 0) + 1
            }
        }
        return counts
    }

    fun learningDoneToday(): Boolean = readableDatabase.rawQuery("SELECT COUNT(*) FROM events WHERE type='learning_session' AND ts>=?", arrayOf(startOfToday().toString())).use {
        it.moveToFirst() && it.getInt(0) > 0
    }

    private fun questionFromCursor(c: android.database.Cursor): JSONObject {
        val details = c.getString(c.getColumnIndexOrThrow("details"))
        val item = if (details.isNullOrEmpty()) JSONObject() else JSONObject(details)
        item.put("id", c.getString(c.getColumnIndexOrThrow("id")))
            .put("q", c.getString(c.getColumnIndexOrThrow("stem")))
            .put("a", JSONArray(c.getString(c.getColumnIndexOrThrow("options"))))
            .put("k", c.getInt(c.getColumnIndexOrThrow("answer")))
            .put("difficulty", c.getInt(c.getColumnIndexOrThrow("difficulty")))
            .put("tip", c.getString(c.getColumnIndexOrThrow("tip")) ?: "")
            .put("subject", c.getString(c.getColumnIndexOrThrow("subject")) ?: "")
            .put("level", c.getString(c.getColumnIndexOrThrow("level")) ?: "")
            .put("enabled", c.getInt(c.getColumnIndexOrThrow("enabled")) != 0)
        if (!item.has("type")) item.put("type", "single")
        return item
    }

    fun questionById(id: String, enabledOnly: Boolean = true): JSONObject? {
        val condition = if (enabledOnly) "id=? AND enabled=1" else "id=?"
        return readableDatabase.rawQuery("SELECT * FROM questions WHERE $condition", arrayOf(id)).use {
            if (it.moveToFirst()) questionFromCursor(it) else null
        }
    }

    fun questionsByIds(ids: List<String>): JSONArray {
        val out = JSONArray()
        ids.forEach { id -> questionById(id)?.let { out.put(it) } }
        return out
    }

    /** 错题本；state=pending|cleared|all。 */
    fun wrongQuestions(state: String = "pending", subject: String? = null, level: String? = null, limit: Int = 200): JSONArray {
        val where = StringBuilder(when (state) { "cleared" -> "w.cleared_at IS NOT NULL"; "all" -> "1=1"; else -> "w.cleared_at IS NULL" })
        val args = mutableListOf<String>()
        if (!subject.isNullOrEmpty()) { where.append(" AND q.subject=?"); args.add(subject) }
        if (!level.isNullOrEmpty()) { where.append(" AND q.level=?"); args.add(level) }
        val out = JSONArray()
        readableDatabase.rawQuery(
            "SELECT q.*, w.wrong_count, w.last_wrong_at, w.cleared_at, w.last_answer, w.source FROM wrong_questions w JOIN questions q ON q.id=w.qid WHERE $where ORDER BY w.last_wrong_at DESC LIMIT ${limit.coerceIn(1, 1000)}",
            args.toTypedArray()
        ).use { c ->
            while (c.moveToNext()) {
                out.put(questionFromCursor(c)
                    .put("wrongCount", c.getInt(c.getColumnIndexOrThrow("wrong_count")))
                    .put("lastWrongAt", c.getLong(c.getColumnIndexOrThrow("last_wrong_at")))
                    .put("clearedAt", c.getLong(c.getColumnIndexOrThrow("cleared_at")))
                    .put("lastAnswer", c.getString(c.getColumnIndexOrThrow("last_answer")) ?: "")
                    .put("wrongSource", c.getString(c.getColumnIndexOrThrow("source")) ?: ""))
            }
        }
        return out
    }

    /** 与 LearningEngine 的抽题范围一致：只统计可用的客观题；TV 可排除文字题。 */
    fun countEligible(subjects: List<String>, levels: List<String>, excludeText: Boolean): Int {
        val where = StringBuilder("enabled=1 AND COALESCE(details,'') NOT LIKE '%\"type\":\"subjective\"%'")
        val args = mutableListOf<String>()
        if (excludeText) where.append(" AND COALESCE(details,'') NOT LIKE '%\"type\":\"text\"%'")
        if (subjects.isNotEmpty()) {
            where.append(" AND subject IN (").append(subjects.joinToString(",") { "?" }).append(")")
            args.addAll(subjects)
        }
        if (levels.isNotEmpty()) {
            where.append(" AND level IN (").append(levels.joinToString(",") { "?" }).append(")")
            args.addAll(levels)
        }
        return readableDatabase.rawQuery("SELECT COUNT(*) FROM questions WHERE $where", args.toTypedArray()).use {
            if (it.moveToFirst()) it.getInt(0) else 0
        }
    }

    fun repetitionStats(): JSONObject = readableDatabase.rawQuery(
        "SELECT COUNT(*),SUM(CASE WHEN due_at<=? THEN 1 ELSE 0 END) FROM question_progress JOIN questions ON questions.id=question_progress.qid WHERE questions.enabled=1", arrayOf(System.currentTimeMillis().toString())
    ).use { if (it.moveToFirst()) JSONObject().put("studied", it.getInt(0)).put("due", it.getInt(1)) else JSONObject().put("studied", 0).put("due", 0) }

    private fun createReviews(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE reviews(id TEXT PRIMARY KEY, nonce TEXT UNIQUE, state TEXT NOT NULL, payload TEXT NOT NULL, ts INTEGER NOT NULL)")
    }

    fun saveReview(value: JSONObject) {
        writableDatabase.insertWithOnConflict("reviews", null, ContentValues().apply {
            put("id", value.getString("id")); put("nonce", value.getJSONObject("input").getString("nonce"))
            put("state", value.optString("state", "pending")); put("payload", value.toString()); put("ts", value.getLong("ts"))
        }, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun noteReview(value: JSONObject) {
        writableDatabase.update("reviews", ContentValues().apply { put("payload", value.toString()) },
            "id=? AND state='pending'", arrayOf(value.getString("id")))
    }

    fun review(id: String): JSONObject? = readableDatabase.rawQuery("SELECT payload FROM reviews WHERE id=?", arrayOf(id)).use {
        if (it.moveToFirst()) JSONObject(it.getString(0)) else null
    }

    fun reviews(state: String): JSONArray {
        val out = JSONArray()
        val filter = if (state == "all") "" else "WHERE state=?"
        readableDatabase.rawQuery("SELECT payload FROM reviews $filter ORDER BY ts DESC LIMIT 200", if (state == "all") null else arrayOf(state)).use {
            while (it.moveToNext()) out.put(JSONObject(it.getString(0)))
        }
        return out
    }

    fun get(key: String, default: String = ""): String =
        readableDatabase.rawQuery("SELECT v FROM kv WHERE k=?", arrayOf(key)).use {
            if (it.moveToFirst()) it.getString(0) ?: default else default
        }

    fun set(key: String, value: String) {
        writableDatabase.insertWithOnConflict("kv", null, ContentValues().apply {
            put("k", key); put("v", value)
        }, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun adminToken(): String = get("admin_token").ifEmpty {
        UUID.randomUUID().toString().also { set("admin_token", it) }
    }

    fun config(): JSONObject {
        val defaults = JSONObject().put("dailyMinutes", 40).put("dailyFreeMinutes", 0).put("sessionMinutes", 10)
            .put("questionsPerRound", 5).put("roundsPerDay", 3).put("passRatio", 0.6)
            .put("windowStart", "18:30").put("windowEnd", "20:00").put("allDay", true).put("spacedRepetitionEnabled", false)
            .put("playMode", "round").put("extraEnabled", true)
            .put("challengeFlowEnabled", false).put("requireLearning", false)
            .put("challengeTiersMinutes", JSONArray().put(10).put(15).put(20).put(25).put(30))
            .put("challengeMaxAttemptsPerDay", 3).put("challengeMaxAttemptsPerTier", 2)
            .put("wrongRetryMaxRounds", 0).put("wrongRetryShowTip", true)
            .put("wrongThreshold", 3).put("extraQuestions", 2)
            .put("difficultyRewardEnabled", false)
            .put("difficultyRewards", JSONObject().put("1", 1).put("2", 2).put("3", 3).put("4", 4).put("5", 5))
            .put("praisePhrases", JSONArray(DEFAULT_PRAISE)).put("encouragePhrases", JSONArray(DEFAULT_ENCOURAGE))
            .put("autoNextSeconds", 0).put("scheduleMode", "allow").put("blockSettingsDuringControl", true).put("theme", if (BuildConfig.FLAVOR == "tv") "dark" else "system")
            .put("holidayMode", "sunday")
            .put("quizSubjects", JSONArray()).put("quizLevels", JSONArray())
            .put("version", 1)
        val saved = try { JSONObject(get("config", "{}")) } catch (e: Exception) { JSONObject() }
        saved.keys().forEach { defaults.put(it, saved.get(it)) }
        // 旧版本默认每天 5 次；首次升级到“每档 2 次”规则时迁到 3 次，家长自定义的其他值保留。
        if (!saved.has("challengeMaxAttemptsPerTier") && saved.optInt("challengeMaxAttemptsPerDay", 5) == 5) {
            defaults.put("challengeMaxAttemptsPerDay", 3)
        }
        if (defaults.optInt("challengeMaxAttemptsPerTier", 2) !in 1..20) defaults.put("challengeMaxAttemptsPerTier", 2)
        defaults.put("challengeTierQuestions", normalizeTierQuestions(saved.optJSONObject("challengeTierQuestions"),
            defaults.optJSONArray("challengeTiersMinutes")))
        // 旧版的四种配色主题合并为深色 / 浅色
        defaults.put("theme", when (defaults.optString("theme")) { "light", "daylight" -> "light"; "system" -> "system"; "dark", "midnight", "nord", "amber" -> "dark"; else -> if (BuildConfig.FLAVOR == "tv") "dark" else "system" })
        val timePattern = Regex("([01][0-9]|2[0-3]):[0-5][0-9]")
        val validStart = timePattern.matches(defaults.optString("windowStart"))
        val validEnd = timePattern.matches(defaults.optString("windowEnd"))
        if (!validStart) defaults.put("windowStart", "18:30")
        if (!validEnd) defaults.put("windowEnd", "20:00")
        if (!saved.has("allDay") && validStart && validEnd && saved.optString("windowStart") == saved.optString("windowEnd")) defaults.put("allDay", true)
        // 旧版的单个时段自动迁移成一周七天；新版按 30 分钟格子保存
        val migrated = normalizeWeek(saved.optJSONArray("weekSlots"))
            ?: if (saved.has("allDay") || saved.has("windowStart") || saved.has("windowEnd")) {
                val oldDefault = !defaults.optBoolean("allDay") &&
                    defaults.optString("windowStart") == "18:30" && defaults.optString("windowEnd") == "20:00"
                if (oldDefault) { defaults.put("allDay", true); fullWeek() }
                else weekFromWindow(defaults.optBoolean("allDay"), defaults.optString("windowStart"), defaults.optString("windowEnd"))
            } else fullWeek()
        defaults.put("weekSlots", migrated)
        if (defaults.optString("holidayMode") !in listOf("sunday", "normal")) defaults.put("holidayMode", "sunday")
            .put("quizSubjects", JSONArray()).put("quizLevels", JSONArray())
        return defaults
    }

    private fun normalizeTierQuestions(raw: JSONObject?, tiers: JSONArray?): JSONObject {
        val out = JSONObject()
        val values = tiers ?: JSONArray(listOf(10, 15, 20, 25, 30))
        for (index in 0 until values.length()) {
            val minutes = values.optInt(index, 0)
            if (minutes !in 1..120) continue
            val value = raw?.optInt(minutes.toString(), minutes) ?: minutes
            out.put(minutes.toString(), value.coerceIn(1, 100))
        }
        return out
    }

    private fun weekFromWindow(allDay: Boolean, start: String, end: String): JSONArray {
        fun minutes(value: String): Int? = try { value.split(":").let { it[0].toInt() * 60 + it[1].toInt() } } catch (_: Exception) { null }
        val from = minutes(start) ?: 18 * 60 + 30
        val to = minutes(end) ?: 20 * 60
        val chars = CharArray(48) { index ->
            val minute = index * 30
            val on = allDay || if (from < to) minute in from until to else minute >= from || minute < to
            if (on) '1' else '0'
        }
        val day = String(chars)
        return JSONArray().apply { repeat(7) { put(day) } }
    }

    private fun fullWeek(): JSONArray = JSONArray().apply { repeat(7) { put("1".repeat(48)) } }

    /** 旧版默认周末时段，仅用于迁移判断 */
    private fun weekendDefault(): JSONArray {
        val empty = "0".repeat(48)
        val weekend = weekFromWindow(false, "09:00", "20:00").optString(0)
        return JSONArray().apply { repeat(5) { put(empty) }; put(weekend); put(weekend) }
    }

    private fun normalizeWeek(raw: JSONArray?): JSONArray? {
        if (raw == null || raw.length() != 7) return null
        val out = JSONArray()
        for (i in 0 until 7) {
            val day = raw.optString(i)
            if (day.length != 48 || day.any { it != '0' && it != '1' }) return null
            out.put(day)
        }
        return out
    }

    fun saveConfig(input: JSONObject): JSONObject {
        val next = config()
        val ranges = mapOf("dailyMinutes" to 1..480, "dailyFreeMinutes" to 0..120, "sessionMinutes" to 1..120,
            "questionsPerRound" to 1..100, "roundsPerDay" to 1..100,
            "challengeMaxAttemptsPerDay" to 1..20, "challengeMaxAttemptsPerTier" to 1..20,
            "wrongRetryMaxRounds" to 0..100,
            "wrongThreshold" to 1..100, "extraQuestions" to 1..100)
        ranges.forEach { (key, range) ->
            if (input.has(key)) {
                val value = input.getDouble(key)
                require(value.isFinite() && value == value.toInt().toDouble() && value.toInt() in range) { "$key 超出范围" }
                next.put(key, value.toInt())
            }
        }
        val wantsAllDay = if (input.has("allDay")) input.getBoolean("allDay") else next.optBoolean("allDay")
        listOf("windowStart", "windowEnd").forEach { key ->
            if (input.has(key)) {
                val valid = Regex("([01][0-9]|2[0-3]):[0-5][0-9]").matches(input.optString(key))
                require(wantsAllDay || valid) { "请输入有效的开始和结束时间" }
                if (valid) next.put(key, input.getString(key))
            }
        }
        if (input.has("passRatio")) {
            val ratio = input.getDouble("passRatio")
            require(ratio.isFinite() && ratio > 0 && ratio <= 1) { "答对比例需要大于 0 且不超过 100%" }
            next.put("passRatio", ratio)
        }
        if (input.has("playMode")) {
            require(input.getString("playMode") in listOf("round", "streak", "practice")) { "未知玩法" }
            next.put("playMode", input.getString("playMode"))
        }
        listOf("extraEnabled", "difficultyRewardEnabled", "allDay", "spacedRepetitionEnabled", "blockSettingsDuringControl",
            "challengeFlowEnabled", "requireLearning", "wrongRetryShowTip").forEach {
            if (input.has(it)) next.put(it, input.getBoolean(it))
        }
        if (input.has("challengeTiersMinutes")) {
            val raw = input.getJSONArray("challengeTiersMinutes")
            require(raw.length() in 1..10) { "挑战档位需要 1–10 个" }
            val tiers = (0 until raw.length()).map { raw.getInt(it) }
            require(tiers.all { it in 1..120 }) { "挑战档位需要为 1–120 分钟" }
            require(tiers.zipWithNext().all { (a, b) -> b > a }) { "挑战档位需要从小到大排列" }
            next.put("challengeTiersMinutes", JSONArray().also { array -> tiers.forEach { array.put(it) } })
        }
        if (input.has("challengeTierQuestions")) {
            val raw = input.getJSONObject("challengeTierQuestions")
            val clean = JSONObject()
            val tiers = next.optJSONArray("challengeTiersMinutes") ?: JSONArray(listOf(10, 15, 20, 25, 30))
            for (index in 0 until tiers.length()) {
                val minutes = tiers.optInt(index, 0)
                if (minutes !in 1..120) continue
                val value = raw.optInt(minutes.toString(), minutes)
                require(value in 1..100) { "每个档位的题量需要为 1–100 题" }
                clean.put(minutes.toString(), value)
            }
            next.put("challengeTierQuestions", clean)
        } else {
            next.put("challengeTierQuestions", normalizeTierQuestions(next.optJSONObject("challengeTierQuestions"),
                next.optJSONArray("challengeTiersMinutes")))
        }
        for (key in listOf("praisePhrases", "encouragePhrases")) if (input.has(key)) {
            val raw = input.getJSONArray(key)
            val clean = JSONArray()
            for (i in 0 until raw.length()) raw.optString(i).trim().takeIf { it.isNotEmpty() }?.let {
                require(it.length <= 40) { "每句鼓励语不超过 40 个字" }
                clean.put(it)
            }
            require(clean.length() <= 30) { "鼓励语最多 30 句" }
            next.put(key, if (clean.length() == 0) JSONArray(if (key == "praisePhrases") DEFAULT_PRAISE else DEFAULT_ENCOURAGE) else clean)
        }
        if (input.has("scheduleMode")) {
            require(input.getString("scheduleMode") in listOf("allow", "control")) { "未知的时段用途" }
            next.put("scheduleMode", input.getString("scheduleMode"))
        }
        for (key in listOf("quizSubjects", "quizLevels")) if (input.has(key)) {
            val raw = input.optJSONArray(key) ?: JSONArray()
            val clean = JSONArray()
            for (i in 0 until minOf(raw.length(), 50)) raw.optString(i).trim().takeIf { it.isNotEmpty() && it.length <= 32 }?.let { value ->
                if (!(0 until clean.length()).any { clean.optString(it) == value }) clean.put(value)
            }
            next.put(key, clean)
        }
        if (input.has("weekSlots")) {
            val clean = normalizeWeek(input.optJSONArray("weekSlots")) ?: throw IllegalArgumentException("可用时段格式不正确")
            next.put("weekSlots", clean)
        }
        if (input.has("holidayMode")) {
            require(input.getString("holidayMode") in listOf("sunday", "normal")) { "未知的节假日规则" }
            next.put("holidayMode", input.getString("holidayMode"))
        }
        if (input.has("theme")) {
            require(input.getString("theme") in listOf("dark", "light", "system")) { "外观需要为深色、浅色或跟随系统" }
            next.put("theme", input.getString("theme"))
        }
        if (input.has("autoNextSeconds")) {
            val value = input.getInt("autoNextSeconds")
            require(value in 0..30) { "自动下一题需要为 0–30 秒，0 表示手动" }
            next.put("autoNextSeconds", value)
        }
        if (input.has("difficultyRewards")) {
            val rewards = input.getJSONObject("difficultyRewards")
            for (star in 1..5) {
                val minutes = rewards.getDouble(star.toString())
                require(minutes.isFinite() && minutes in 0.1..120.0) { "每题奖励需要为 0.1–120 分钟" }
            }
            next.put("difficultyRewards", rewards)
        }
        next.put("version", next.optInt("version", 1) + 1)
        set("config", next.toString())
        return next
    }

    fun questions(subject: String? = null, level: String? = null, limit: Int = 200, spaced: Boolean = false,
                   enabledOnly: Boolean = true, sortBy: String = "random"): JSONArray {
        val where = StringBuilder(if (enabledOnly) "enabled=1" else "1=1")
        val args = mutableListOf<String>()
        if (!subject.isNullOrEmpty()) { where.append(" AND subject=?"); args.add(subject) }
        if (!level.isNullOrEmpty()) { where.append(" AND level=?"); args.add(level) }
        val out = JSONArray()
        val source = if (spaced) "questions LEFT JOIN question_progress progress ON questions.id=progress.qid" else "questions"
        val order = if (spaced) "CASE WHEN progress.due_at<=${System.currentTimeMillis()} THEN 0 WHEN progress.qid IS NULL THEN 1 ELSE 2 END, progress.due_at ASC, RANDOM()"
            else when (sortBy) { "newest" -> "questions.created_at DESC, questions.rowid DESC"; "oldest" -> "questions.created_at ASC, questions.rowid ASC"; else -> "RANDOM()" }
        readableDatabase.rawQuery("SELECT questions.* FROM $source WHERE $where ORDER BY $order LIMIT ${limit.coerceIn(1, 5000)}", args.toTypedArray()).use { c ->
            while (c.moveToNext()) {
                val details = c.getString(c.getColumnIndexOrThrow("details"))
                val item = if (details.isNullOrEmpty()) JSONObject() else JSONObject(details)
                item.put("id", c.getString(c.getColumnIndexOrThrow("id")))
                    .put("q", c.getString(c.getColumnIndexOrThrow("stem")))
                    .put("a", JSONArray(c.getString(c.getColumnIndexOrThrow("options"))))
                    .put("k", c.getInt(c.getColumnIndexOrThrow("answer")))
                    .put("difficulty", c.getInt(c.getColumnIndexOrThrow("difficulty")))
                    .put("tip", c.getString(c.getColumnIndexOrThrow("tip")) ?: "")
                    .put("subject", c.getString(c.getColumnIndexOrThrow("subject")) ?: "")
                    .put("level", c.getString(c.getColumnIndexOrThrow("level")) ?: "")
                    // 必须回传 enabled：管理端靠它区分「启用 / 已暂停」，
                    // 否则暂停的题在页面上永远看不到，用户会以为题目丢了。
                    .put("enabled", c.getInt(c.getColumnIndexOrThrow("enabled")) != 0)
                if (!item.has("type")) item.put("type", "single")
                out.put(item)
            }
        }
        return out
    }

    fun countQuestions(): Int = readableDatabase.rawQuery("SELECT COUNT(*) FROM questions WHERE enabled=1", null).use {
        if (it.moveToFirst()) it.getInt(0) else 0
    }

    /** 包含已暂停题的题目总数：用于判断内置题库是否已经导入过，避免暂停全部题目后重复播种。 */
    fun totalQuestions(): Int = readableDatabase.rawQuery("SELECT COUNT(*) FROM questions", null).use {
        if (it.moveToFirst()) it.getInt(0) else 0
    }

    fun upsertQuestion(item: JSONObject): String {
        val stem = item.optString("q").trim()
        require(stem.isNotEmpty() && stem.length <= 5000) { "请填写题干" }
        val type = item.optString("type", "single")
        require(type in listOf("single", "multiple", "boolean", "text", "subjective")) { "不支持此题型" }
        val options = if (type == "boolean") JSONArray(listOf("正确", "错误")) else item.optJSONArray("a") ?: JSONArray()
        if (type != "text" && type != "subjective") {
            require(options.length() in 2..8) { "需要 2–8 个选项" }
            for (i in 0 until options.length()) require(options.getString(i).isNotBlank()) { "选项不能为空" }
        }
        val indices = if (type == "multiple") item.optJSONArray("correctIndices") ?: JSONArray()
            else JSONArray().put(item.optInt("k", -1))
        if (type != "text" && type != "subjective") {
            require(indices.length() > 0) { "请选择正确答案" }
            for (i in 0 until indices.length()) require(indices.getInt(i) in 0 until options.length()) { "答案序号超出选项范围" }
        } else if (type == "text") {
            val answers = item.optJSONArray("answers") ?: JSONArray()
            require(answers.length() > 0) { "填空题需要至少一个可接受的答案" }
            for (i in 0 until answers.length()) require(answers.getString(i).isNotBlank()) { "答案不能为空" }
        }
        val difficulty = item.optInt("difficulty", 2)
        require(difficulty in 1..5) { "难度需要为 1–5 星" }
        val id = item.optString("id").ifEmpty { "q_" + UUID.randomUUID().toString() }
        val enabled = if (item.has("enabled")) { if (item.optBoolean("enabled", true)) 1 else 0 } else 1
        val details = JSONObject(item.toString()).put("type", type)
        writableDatabase.insertWithOnConflict("questions", null, ContentValues().apply {
            put("id", id); put("subject", item.optString("subject", "常识"))
            put("level", item.optString("level", "")); put("difficulty", difficulty)
            put("stem", stem); put("options", options.toString()); put("answer", if (type == "text" || type == "subjective") 0 else indices.getInt(0))
            put("tip", item.optString("tip")); put("enabled", enabled); put("details", details.toString())
        }, SQLiteDatabase.CONFLICT_REPLACE)
        return id
    }

    fun importQuestions(items: JSONArray): Int {
        require(items.length() in 1..5000) { "每次导入 1–5000 道题" }
        val db = writableDatabase
        db.beginTransaction()
        try {
            for (i in 0 until items.length()) upsertQuestion(items.getJSONObject(i))
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
        return items.length()
    }

    private fun stemKey(value: String): String = value.trim().replace(Regex("\\s+"), " ").lowercase(java.util.Locale.ROOT)

    private fun existingStems(): MutableMap<String, String> {
        val map = HashMap<String, String>()
        readableDatabase.rawQuery("SELECT id, stem FROM questions", null).use { cursor ->
            while (cursor.moveToNext()) map[stemKey(cursor.getString(1) ?: "")] = cursor.getString(0)
        }
        return map
    }

    private fun withDefaults(source: JSONObject, defaults: JSONObject?): JSONObject {
        val item = JSONObject(source.toString())
        if (item.optString("subject").isBlank()) {
            val subject = defaults?.optString("subject").orEmpty().trim()
            item.put("subject", subject.ifEmpty { "常识" })
        }
        if (item.optString("level").isBlank()) {
            item.put("level", defaults?.optString("level").orEmpty().trim())
        }
        return item
    }

    private fun questionExists(id: String): Boolean = readableDatabase.rawQuery("SELECT 1 FROM questions WHERE id=?", arrayOf(id)).use { it.moveToFirst() }

    /** 题库导入：mode=append|upsert|replace；dedupe=skip|update|allow。replace 在事务内先备份。 */
    fun importWithOptions(items: JSONArray, mode: String = "append", dedupe: String = "skip", defaults: JSONObject? = null, dryRun: Boolean = false): JSONObject {
        require(items.length() in 1..5000) { "每次导入 1–5000 道题" }
        require(mode in listOf("append", "upsert", "replace")) { "未知的导入方式" }
        require(dedupe in listOf("skip", "update", "allow")) { "未知的重复处理方式" }
        var added = 0
        var updated = 0
        var skipped = 0
        val errors = JSONArray()
        var backupId = ""
        if (mode == "replace" && !dryRun) backupId = createBackup().optString("id")

        val db = writableDatabase
        db.beginTransaction()
        var committed = false
        try {
            if (mode == "replace") {
                db.delete("questions", null, null)
                // 整库替换后旧题组和轮换进度已失效，清掉未完成挑战/学习组，避免引用已删除题目。
                db.execSQL("DELETE FROM kv WHERE k='active_round' OR k='learn_set' OR k LIKE 'rotation|%'")
            }
            val stems = if (mode == "replace") HashMap<String, String>() else existingStems()
            for (i in 0 until items.length()) {
                try {
                    val item = withDefaults(items.getJSONObject(i), defaults)
                    val stem = stemKey(item.optString("q"))
                    val knownId = stems[stem]
                    if (mode == "upsert" && item.optString("id").isNotEmpty()) {
                        val existed = questionExists(item.getString("id"))
                        upsertQuestion(item)
                        if (existed) updated++ else added++
                        stems[stem] = item.getString("id")
                        continue
                    }
                    if (mode != "replace" && knownId != null && dedupe != "allow") {
                        if (dedupe == "skip") { skipped++; continue }
                        item.put("id", knownId)
                        upsertQuestion(item)
                        updated++
                        continue
                    }
                    val id = upsertQuestion(item)
                    added++
                    stems[stem] = id
                } catch (e: Exception) {
                    errors.put(JSONObject().put("row", i + 1).put("message", e.message ?: "题目格式不正确"))
                }
            }
            committed = dryRun || !(mode == "replace" && errors.length() > 0)
            if (committed && !dryRun) db.setTransactionSuccessful()
        } finally { db.endTransaction() }
        return JSONObject().put("added", if (dryRun || (mode == "replace" && !committed)) 0 else added)
            .put("updated", if (dryRun || (mode == "replace" && !committed)) 0 else updated)
            .put("skipped", skipped).put("errors", errors).put("dryRun", dryRun)
            .put("rolledBack", !committed && !dryRun).put("backupId", backupId)
    }

    private fun backupDir(): File = File(appContext.filesDir, "question-backups").apply { mkdirs() }

    fun createBackup(): JSONObject {
        val items = questions(limit = 5000, enabledOnly = false)
        val createdAt = System.currentTimeMillis()
        val id = "questions-$createdAt"
        val payload = JSONObject().put("version", 2).put("createdAt", createdAt)
            .put("count", items.length()).put("items", items)
        val file = File(backupDir(), "$id.json")
        file.writeText(payload.toString(), Charsets.UTF_8)
        val files = backupDir().listFiles()?.filter { it.isFile && it.name.endsWith(".json") }?.sortedByDescending { it.lastModified() } ?: emptyList()
        files.drop(5).forEach { it.delete() }
        return JSONObject().put("id", id).put("createdAt", createdAt).put("count", items.length()).put("size", file.length())
    }

    fun listBackups(): JSONArray {
        val out = JSONArray()
        val files = backupDir().listFiles()?.filter { it.isFile && it.name.endsWith(".json") }?.sortedByDescending { it.lastModified() } ?: emptyList()
        for (file in files.take(5)) {
            val info = try { JSONObject(file.readText(Charsets.UTF_8)) } catch (e: Exception) { JSONObject() }
            out.put(JSONObject().put("id", file.nameWithoutExtension)
                .put("createdAt", info.optLong("createdAt", file.lastModified()))
                .put("count", info.optInt("count", 0)).put("size", file.length()))
        }
        return out
    }

    fun backupBytes(id: String): ByteArray? {
        if (!Regex("^questions-\\d+$").matches(id)) return null
        val file = File(backupDir(), "$id.json")
        if (!file.exists()) return null
        return file.readBytes()
    }

    fun restoreBackup(id: String): JSONObject {
        require(Regex("^questions-\\d+$").matches(id)) { "备份编号不正确" }
        val file = File(backupDir(), "$id.json")
        require(file.exists()) { "备份不存在" }
        val payload = JSONObject(file.readText(Charsets.UTF_8))
        val items = payload.optJSONArray("items") ?: JSONArray()
        val before = createBackup()
        val db = writableDatabase
        db.beginTransaction()
        try {
            db.delete("questions", null, null)
            for (i in 0 until items.length()) upsertQuestion(items.getJSONObject(i))
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
        return JSONObject().put("ok", true).put("restored", items.length()).put("beforeBackup", before)
    }

    fun deleteQuestions(ids: List<String>): Int {
        val db = writableDatabase
        var count = 0
        db.beginTransaction()
        try {
            ids.forEach { count += db.delete("questions", "id=?", arrayOf(it)) }
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
        return count
    }

    fun deleteQuestion(id: String): Boolean = writableDatabase.delete("questions", "id=?", arrayOf(id)) > 0

    fun setEnabled(ids: List<String>, enabled: Boolean): Int {
        val db = writableDatabase; var count = 0
        db.beginTransaction()
        try {
            ids.forEach { id ->
                count += db.update("questions", android.content.ContentValues().apply { put("enabled", if (enabled) 1 else 0) }, "id=?", arrayOf(id))
            }
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
        return count
    }

    fun logEvent(type: String, payload: JSONObject) {
        writableDatabase.execSQL("INSERT INTO events(type,payload,ts) VALUES(?,?,?)", arrayOf(type, payload.toString(), System.currentTimeMillis()))
    }

    fun recentEvents(limit: Int = 50): JSONArray {
        val out = JSONArray()
        readableDatabase.rawQuery("SELECT type,payload,ts FROM events WHERE type!='usage' ORDER BY id DESC LIMIT ${limit.coerceIn(1, 500)}", null).use { c ->
            while (c.moveToNext()) out.put(JSONObject().put("type", c.getString(0)).put("payload", JSONObject(c.getString(1))).put("ts", c.getLong(2)))
        }
        return out
    }

    fun challengeSummary(start: Long, end: Long): JSONObject {
        var count = 0
        var totalMs = 0L
        var passed = 0
        var retryPassed = 0
        var failed = 0
        var abandoned = 0
        readableDatabase.rawQuery("SELECT payload FROM events WHERE type='challenge_attempt' AND ts>=? AND ts<?",
            arrayOf(start.toString(), end.toString())).use { cursor ->
            while (cursor.moveToNext()) {
                val p = try { JSONObject(cursor.getString(0)) } catch (_: Exception) { JSONObject() }
                count++
                totalMs += p.optLong("durationMs").coerceAtLeast(0L)
                when (p.optString("status")) {
                    "passed" -> passed++
                    "retry_passed" -> { passed++; retryPassed++ }
                    "failed" -> failed++
                    "abandoned" -> abandoned++
                }
            }
        }
        return JSONObject().put("count", count).put("totalMs", totalMs)
            .put("avgMs", if (count > 0) totalMs / count else 0L)
            .put("passed", passed).put("retryPassed", retryPassed)
            .put("failed", failed).put("abandoned", abandoned)
    }

    fun challengeAttempts(start: Long, end: Long, limit: Int = 100): JSONObject {
        val items = JSONArray()
        readableDatabase.rawQuery("SELECT payload,ts FROM events WHERE type='challenge_attempt' AND ts>=? AND ts<? ORDER BY id DESC LIMIT ?",
            arrayOf(start.toString(), end.toString(), limit.coerceIn(1, 500).toString())).use { cursor ->
            while (cursor.moveToNext()) {
                val item = try { JSONObject(cursor.getString(0)) } catch (_: Exception) { JSONObject() }
                item.put("ts", cursor.getLong(1))
                items.put(item)
            }
        }
        return JSONObject().put("items", items).put("summary", challengeSummary(start, end))
    }

    fun stats(start: Long, end: Long): JSONObject {
        var usedMs = 0L
        var answered = 0
        var correct = 0
        var rounds = 0
        var challengeCount = 0
        var challengeMs = 0L
        readableDatabase.rawQuery("SELECT type,payload FROM events WHERE ts>=? AND ts<?", arrayOf(start.toString(), end.toString())).use { c ->
            while (c.moveToNext()) {
                val p = try { JSONObject(c.getString(1)) } catch (e: Exception) { JSONObject() }
                when (c.getString(0)) {
                    "usage" -> usedMs += p.optLong("milliseconds")
                    "answer" -> { answered++; if (p.optBoolean("correct")) correct++ }
                    "quiz" -> if (!p.optBoolean("native")) { answered += p.optInt("total"); correct += p.optInt("correct") }
                    "quiz_pass" -> rounds++
                    "challenge_attempt" -> {
                        challengeCount++
                        challengeMs += p.optLong("durationMs").coerceAtLeast(0L)
                    }
                }
            }
        }
        return JSONObject().put("usedMinutes", usedMs / 60000.0).put("watch", usedMs / 60000.0)
            .put("answered", answered).put("correct", correct).put("rounds", rounds)
            .put("challengeCount", challengeCount).put("challengeMinutes", challengeMs / 60000.0)
            .put("challengeAvgMinutes", if (challengeCount > 0) challengeMs / challengeCount / 60000.0 else 0.0)
            .put("accuracy", if (answered > 0) correct * 100 / answered else 0)
    }

    fun todayStats(): JSONObject = stats(startOfToday(), Long.MAX_VALUE)
    // status() 每秒都会调用，这里直接计数，不再解析今天的全部事件
    fun roundsDoneToday(): Int = readableDatabase.rawQuery("SELECT COUNT(*) FROM events WHERE type='quiz_pass' AND ts>=?", arrayOf(startOfToday().toString())).use {
        if (it.moveToFirst()) it.getInt(0) else 0
    }

    fun historyDays(days: Int = 7): JSONArray {
        val out = JSONArray()
        for (d in 0 until days.coerceIn(1, 90)) {
            val cal = Calendar.getInstance()
            cal.timeInMillis = startOfToday()
            cal.add(Calendar.DAY_OF_YEAR, -d)
            val start = cal.timeInMillis
            val label = if (d == 0) "今天" else if (d == 1) "昨天" else "${cal.get(Calendar.MONTH) + 1}/${cal.get(Calendar.DAY_OF_MONTH)}"
            cal.add(Calendar.DAY_OF_YEAR, 1)
            out.put(stats(start, cal.timeInMillis).put("label", label))
        }
        return out
    }

    /* ---------- 英语背诵 ---------- */

    fun englishRecordingDir(): File = File(appContext.filesDir, "english-recordings").apply { if (!exists()) mkdirs() }

    fun englishTexts(enabledOnly: Boolean = false): JSONArray {
        val out = JSONArray()
        val where = if (enabledOnly) "enabled=1" else "1=1"
        readableDatabase.rawQuery("SELECT id,title,grade,unit,content,translation,sentences,enabled,created_at FROM english_texts WHERE $where ORDER BY created_at ASC, id ASC", null).use { c ->
            while (c.moveToNext()) {
                out.put(JSONObject()
                    .put("id", c.getString(0)).put("title", c.getString(1))
                    .put("grade", c.getString(2) ?: "").put("unit", c.getString(3) ?: "")
                    .put("content", c.getString(4)).put("translation", c.getString(5) ?: "")
                    .put("sentences", try { JSONArray(c.getString(6) ?: "[]") } catch (_: Exception) { JSONArray() })
                    .put("enabled", c.getInt(7) != 0).put("createdAt", c.getLong(8)))
            }
        }
        return out
    }

    fun englishText(id: String): JSONObject? {
        readableDatabase.rawQuery("SELECT id,title,grade,unit,content,translation,sentences,enabled,created_at FROM english_texts WHERE id=?", arrayOf(id)).use { c ->
            if (!c.moveToFirst()) return null
            return JSONObject()
                .put("id", c.getString(0)).put("title", c.getString(1))
                .put("grade", c.getString(2) ?: "").put("unit", c.getString(3) ?: "")
                .put("content", c.getString(4)).put("translation", c.getString(5) ?: "")
                .put("sentences", try { JSONArray(c.getString(6) ?: "[]") } catch (_: Exception) { JSONArray() })
                .put("enabled", c.getInt(7) != 0).put("createdAt", c.getLong(8))
        }
    }

    fun upsertEnglishText(input: JSONObject): String {
        val id = input.optString("id").takeIf { it.isNotEmpty() } ?: UUID.randomUUID().toString()
        val title = input.optString("title").trim()
        val content = input.optString("content").trim()
        require(title.isNotEmpty() && content.isNotEmpty()) { "标题和英文原文不能为空" }
        val values = ContentValues().apply {
            put("id", id)
            put("title", title)
            put("grade", input.optString("grade").trim())
            put("unit", input.optString("unit").trim())
            put("content", content)
            put("translation", input.optString("translation").trim())
            put("sentences", (input.optJSONArray("sentences") ?: JSONArray()).toString())
            put("enabled", if (input.optBoolean("enabled", true)) 1 else 0)
            put("created_at", input.optLong("createdAt", System.currentTimeMillis()))
        }
        writableDatabase.insertWithOnConflict("english_texts", null, values, SQLiteDatabase.CONFLICT_REPLACE)
        return id
    }

    fun deleteEnglishText(id: String): Boolean {
        val recordings = englishRecordings(id)
        for (i in 0 until recordings.length()) {
            englishRecordingFile(recordings.optJSONObject(i).optString("id"))?.delete()
        }
        writableDatabase.delete("english_recordings", "text_id=?", arrayOf(id))
        writableDatabase.delete("english_progress", "text_id=?", arrayOf(id))
        return writableDatabase.delete("english_texts", "id=?", arrayOf(id)) > 0
    }

    fun englishProgress(textId: String): JSONArray {
        val out = JSONArray()
        readableDatabase.rawQuery("SELECT text_id,mode,scope,sentence_index,attempts,completed,updated_at FROM english_progress WHERE text_id=? ORDER BY sentence_index ASC", arrayOf(textId)).use { c ->
            while (c.moveToNext()) out.put(JSONObject()
                .put("textId", c.getString(0)).put("mode", c.getString(1)).put("scope", c.getString(2))
                .put("sentenceIndex", c.getInt(3)).put("attempts", c.getInt(4)).put("completed", c.getInt(5) != 0)
                .put("updatedAt", c.getLong(6)))
        }
        return out
    }

    fun saveEnglishProgress(textId: String, mode: String, scope: String, sentenceIndex: Int, completed: Boolean, attempts: Int): JSONObject {
        val values = ContentValues().apply {
            put("text_id", textId); put("mode", mode); put("scope", scope); put("sentence_index", sentenceIndex)
            put("attempts", attempts.coerceAtLeast(0)); put("completed", if (completed) 1 else 0); put("updated_at", System.currentTimeMillis())
        }
        writableDatabase.insertWithOnConflict("english_progress", null, values, SQLiteDatabase.CONFLICT_REPLACE)
        return JSONObject().put("textId", textId).put("mode", mode).put("scope", scope).put("sentenceIndex", sentenceIndex)
            .put("completed", completed).put("attempts", attempts)
    }

    fun englishRecordings(textId: String? = null, mode: String? = null): JSONArray {
        val out = JSONArray()
        val where = StringBuilder("1=1")
        val args = mutableListOf<String>()
        if (!textId.isNullOrEmpty()) { where.append(" AND text_id=?"); args.add(textId) }
        if (!mode.isNullOrEmpty()) { where.append(" AND mode=?"); args.add(mode) }
        readableDatabase.rawQuery("SELECT id,text_id,mode,scope,sentence_index,file_name,duration_ms,size,parent_review,created_at FROM english_recordings WHERE $where ORDER BY created_at DESC, id DESC", args.toTypedArray()).use { c ->
            while (c.moveToNext()) out.put(JSONObject()
                .put("id", c.getString(0)).put("textId", c.getString(1)).put("mode", c.getString(2)).put("scope", c.getString(3))
                .put("sentenceIndex", c.getInt(4)).put("fileName", c.getString(5))
                .put("durationMs", c.getLong(6)).put("size", c.getLong(7))
                .put("parentReview", c.getString(8) ?: "").put("createdAt", c.getLong(9)))
        }
        return out
    }

    fun addEnglishRecording(textId: String, mode: String, scope: String, sentenceIndex: Int, fileName: String, durationMs: Long, size: Long): String {
        val id = UUID.randomUUID().toString()
        val values = ContentValues().apply {
            put("id", id); put("text_id", textId); put("mode", mode); put("scope", scope); put("sentence_index", sentenceIndex)
            put("file_name", fileName); put("duration_ms", durationMs); put("size", size); put("created_at", System.currentTimeMillis())
        }
        writableDatabase.insert("english_recordings", null, values)
        pruneEnglishRecordings(textId)
        return id
    }

    fun englishRecordingFile(id: String): File? {
        val name = readableDatabase.rawQuery("SELECT file_name FROM english_recordings WHERE id=?", arrayOf(id)).use { c ->
            if (c.moveToFirst()) c.getString(0) else null
        } ?: return null
        return File(englishRecordingDir(), name)
    }

    fun reviewRecording(id: String, review: String): Boolean {
        val values = ContentValues().apply { put("parent_review", review) }
        return writableDatabase.update("english_recordings", values, "id=?", arrayOf(id)) > 0
    }

    fun deleteRecording(id: String): Boolean {
        englishRecordingFile(id)?.delete()
        return writableDatabase.delete("english_recordings", "id=?", arrayOf(id)) > 0
    }

    fun pruneEnglishRecordings(textId: String, keep: Int = 50, days: Int = 30) {
        val cutoff = System.currentTimeMillis() - days.toLong() * 24L * 60L * 60L * 1000L
        val ids = mutableListOf<String>()
        readableDatabase.rawQuery("SELECT id,created_at FROM english_recordings WHERE text_id=? AND (created_at<? OR id NOT IN (SELECT id FROM english_recordings WHERE text_id=? ORDER BY created_at DESC, id DESC LIMIT ?)) ORDER BY created_at DESC", arrayOf(textId, cutoff.toString(), textId, keep.toString())).use { c ->
            while (c.moveToNext()) ids.add(c.getString(0))
        }
        ids.forEach { id ->
            englishRecordingFile(id)?.delete()
            writableDatabase.delete("english_recordings", "id=?", arrayOf(id))
        }
    }

    fun englishStats(): JSONObject {
        val texts = englishTexts()
        var readDone = 0
        var reciteDone = 0
        var fullDone = 0
        var recordings = 0
        readableDatabase.rawQuery("SELECT mode,scope,completed FROM english_progress", null).use { c ->
            while (c.moveToNext()) {
                val mode = c.getString(0); val scope = c.getString(1); val done = c.getInt(2) != 0
                if (!done) continue
                when { mode == "read" -> readDone++; mode == "recite" && scope == "sentence" -> reciteDone++; mode == "recite" && scope == "full" -> fullDone++ }
            }
        }
        readableDatabase.rawQuery("SELECT COUNT(*) FROM english_recordings", null).use { c -> if (c.moveToFirst()) recordings = c.getInt(0) }
        return JSONObject().put("texts", texts.length()).put("readDone", readDone).put("reciteDone", reciteDone)
            .put("fullDone", fullDone).put("recordings", recordings)
    }

    fun startOfToday(): Long = Calendar.getInstance().apply {
        set(Calendar.HOUR_OF_DAY, 0); set(Calendar.MINUTE, 0); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
    }.timeInMillis
}
