package ai.lankford.ompui.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SavedHostRulesTest {
    @Test fun defaultNameUsesFirstLabelOrWholeLiteralAuthority() {
        assertEquals("studio", SavedHostRules.defaultName("https://studio.netbird.cloud:3443"))
        assertEquals("192.168.1.20:3000", SavedHostRules.defaultName("http://192.168.1.20:3000"))
        assertEquals("[::1]:3000", SavedHostRules.defaultName("http://[::1]:3000"))
        assertEquals("localhost:3000", SavedHostRules.defaultName("http://localhost:3000"))
        assertEquals("example", SavedHostRules.defaultName("https://example.com"))
        assertEquals("studio", SavedHostRules.defaultName("http://studio"))
    }

    @Test fun cleanNameCollapsesControlsAndCaps() {
        val origin = "https://studio.netbird.cloud"
        assertEquals("studio", SavedHostRules.cleanName("  \t ", origin))
        assertEquals("Desk one two", SavedHostRules.cleanName(" Desk\n\u0007one \r\n two ", origin))
        assertEquals("a".repeat(40), SavedHostRules.cleanName("a".repeat(60), origin))
    }

    @Test fun addRefusesDuplicatesAndFullList() {
        val full = (1..16).map { SavedHost("http://h$it", "h$it", it.toLong()) }
        assertNull(SavedHostRules.add(full, "http://new", 99))
        assertNull(SavedHostRules.add(full, "https://new", 99, "sha256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"))
        assertEquals(16, full.size)
        val one = listOf(SavedHost("http://a", "a", 1))
        assertNull(SavedHostRules.add(one, "http://a", 99))
        assertEquals(listOf(SavedHost("http://a", "a", 1)), one)
        assertEquals(SavedHost("http://b.example", "b", 5), SavedHostRules.add(one, "http://b.example", 5)!!.last())
        val pin = "sha256:0123456789abcdefABCDEF_-0123456789abcdefABC"
        assertEquals(
            SavedHost("https://c.example", "c", 6, pin),
            SavedHostRules.add(one, "https://c.example", 6, pin)!!.last(),
        )
    }

    @Test fun setPinAddsOrUpdatesWhileRetainingCustomNameAndEnforcingLimit() {
        val pinA = "sha256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
        val pinB = "sha256:0123456789abcdefABCDEF_-0123456789abcdefABC"
        val existing = listOf(SavedHost("https://studio.example", "Workstation", 5, pinA))
        val updated = SavedHostRules.setPin(existing, "https://studio.example", pinB, 42)!!
        assertEquals(listOf(SavedHost("https://studio.example", "Workstation", 42, pinB)), updated)

        val added = SavedHostRules.setPin(existing, "https://other.example", pinB, 50)!!
        assertEquals(2, added.size)
        assertEquals(SavedHost("https://other.example", "other", 50, pinB), added.last())

        val full = (1..16).map { SavedHost("https://h$it", "h$it", it.toLong()) }
        assertNull(SavedHostRules.setPin(full, "https://new", pinA, 99))
        val updatedInFull = SavedHostRules.setPin(full, "https://h3", pinA, 99)!!
        assertEquals(SavedHost("https://h3", "h3", 99, pinA), updatedInFull[2])
    }

    @Test fun touchReordersAndRemoveTakesOnlyOne() {
        val hosts = listOf(SavedHost("http://a", "a", 1), SavedHost("http://b", "b", 2), SavedHost("http://c", "c", 3))
        assertEquals(listOf("http://c", "http://b", "http://a"), SavedHostRules.ordered(hosts).map { it.origin })
        val touched = SavedHostRules.touch(hosts, "http://a", 10)
        assertEquals(listOf("http://a", "http://c", "http://b"), SavedHostRules.ordered(touched).map { it.origin })
        assertEquals(listOf("http://a", "http://c"), SavedHostRules.remove(hosts, "http://b").map { it.origin })
    }
}
