package com.studyontv.tv

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject





object SeedAssets {
    private val TYPES = setOf("single", "multiple", "boolean", "text", "subjective")

    fun ensureQuestions(context: Context, store: LocalStore) {
        // 用「题目的总数」而不是启用数判断：家长把内置题全部暂停后，
        // 不能因为 countQuestions()==0 就在下次启动时重新灌入一份（会产生重复题并覆盖暂停状态）。
        if (store.totalQuestions() > 0) return
        try {
            val raw = context.assets.open("questions.json").use { it.readBytes().toString(Charsets.UTF_8) }
            val arr = JSONArray(raw)
            val normalized = JSONArray()
            for (i in 0 until arr.length()) {
                val src = arr.getJSONObject(i)
                // 透传整条题目（type/correctIndices/answers/modelAnswer/rubric 等），只补齐缺失的默认值；
                // 旧实现只复制 q/a/k/tip，会把多选题、填空题、主观题静默降级成单选题。
                val item = JSONObject(src.toString())
                if (!item.has("q") && src.has("stem")) item.put("q", src.optString("stem"))
                if (!item.has("a")) src.optJSONArray("options")?.let { item.put("a", it) }
                if (item.optString("subject").isBlank()) item.put("subject", "常识")
                if (item.optString("level").isBlank()) {
                    item.put("level", src.optString("grade", "四年级").ifBlank { "四年级" })
                }
                if (!item.has("difficulty")) item.put("difficulty", 2)
                if (!item.has("tip")) item.put("tip", "")
                if (item.has("type") && item.optString("type") !in TYPES) item.remove("type")
                if (!item.has("k")) {
                    val type = item.optString("type", "single")
                    if (src.has("answerIndex")) item.put("k", src.optInt("answerIndex"))
                    else if (!src.has("correctIndices") && type != "text" && type != "subjective") item.put("k", 0)
                }
                normalized.put(item)
            }
            store.importQuestions(normalized)
        } catch (e: Exception) {
        }
    }
}
