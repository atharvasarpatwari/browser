package com.nova.browser

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.UUID

class SavedPagesTest {
    @Test
    fun onlyOwnIdsNameAFile() {
        assertTrue(SavedPagesStore.validId(UUID.randomUUID().toString()))
        for (bad in listOf("", "index", "../index", "../../shared_prefs/nova", "index.json", "${UUID.randomUUID()}/../x", "------------------------------------")) {
            assertFalse(bad, SavedPagesStore.validId(bad))
        }
    }
}
