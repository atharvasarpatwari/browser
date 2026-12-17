package com.nova.browser

import org.junit.Assert.assertEquals
import org.junit.Test

class DownloadFilenameTest {
    @Test
    fun duplicateDownloadsGetNumberedNames() {
        assertEquals("report.pdf", numberedFilename("report.pdf", 0))
        assertEquals("report (1).pdf", numberedFilename("report.pdf", 1))
        assertEquals("archive.tar (2).gz", numberedFilename("archive.tar.gz", 2))
        assertEquals("download (3)", numberedFilename("download", 3))
    }

    @Test
    fun finishedDownloadsAreTheFilesButNotPartials() {
        val dir = kotlin.io.path.createTempDirectory("nova-dl").toFile()
        try {
            java.io.File(dir, "report.bin").apply { writeText("a"); setLastModified(1_000_000L) }
            java.io.File(dir, "report (1).bin").apply { writeText("b"); setLastModified(2_000_000L) }
            java.io.File(dir, "movie.mp4.part").writeText("unfinished")
            java.io.File(dir, "sub").mkdirs()
            assertEquals(listOf("report.bin", "report (1).bin"), finishedDownloadFiles(dir).map { it.name })
            assertEquals(emptyList<java.io.File>(), finishedDownloadFiles(java.io.File(dir, "missing")))
        } finally {
            dir.deleteRecursively()
        }
    }
}
