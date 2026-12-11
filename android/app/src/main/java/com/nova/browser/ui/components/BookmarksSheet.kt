package com.nova.browser.ui.components

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.OfflinePin
import androidx.compose.material.icons.filled.Star
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.nova.browser.model.Bookmark
import com.nova.browser.model.HistoryEntry
import com.nova.browser.SavedPage
import java.text.DateFormat
import java.util.Date

enum class LibraryTab { BOOKMARKS, HISTORY, SAVED }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LibrarySheet(
    bookmarks: List<Bookmark>,
    history: List<HistoryEntry>,
    onOpen: (String) -> Unit,
    onRemoveBookmark: (String) -> Unit,
    onRemoveHistory: (String) -> Unit,
    onClearHistory: () -> Unit,
    savedPages: List<SavedPage>,
    onOpenSaved: (String) -> Unit,
    onRemoveSaved: (String) -> Unit,
    onDismiss: () -> Unit,
    initialTab: LibraryTab = LibraryTab.BOOKMARKS
) {
    var tab by remember { mutableStateOf(initialTab) }

    ModalBottomSheet(onDismissRequest = onDismiss) {
        TabRow(selectedTabIndex = tab.ordinal) {
            Tab(
                selected = tab == LibraryTab.BOOKMARKS,
                onClick = { tab = LibraryTab.BOOKMARKS },
                text = { Text("Bookmarks") },
                icon = { Icon(Icons.Filled.Star, contentDescription = null) }
            )
            Tab(
                selected = tab == LibraryTab.HISTORY,
                onClick = { tab = LibraryTab.HISTORY },
                text = { Text("History") },
                icon = { Icon(Icons.Filled.History, contentDescription = null) }
            )
            Tab(
                selected = tab == LibraryTab.SAVED,
                onClick = { tab = LibraryTab.SAVED },
                text = { Text("Saved") },
                icon = { Icon(Icons.Filled.OfflinePin, contentDescription = null) }
            )
        }

        Box(modifier = Modifier.heightIn(min = 200.dp, max = 480.dp)) {
            when (tab) {
                LibraryTab.BOOKMARKS -> BookmarksList(bookmarks, onOpen, onRemoveBookmark)
                LibraryTab.HISTORY -> HistoryList(history, onOpen, onRemoveHistory, onClearHistory)
                LibraryTab.SAVED -> SavedList(savedPages, onOpenSaved, onRemoveSaved)
            }
        }

        Spacer(Modifier.height(12.dp))
    }
}

@Composable
private fun BookmarksList(
    bookmarks: List<Bookmark>,
    onOpen: (String) -> Unit,
    onRemove: (String) -> Unit
) {
    if (bookmarks.isEmpty()) {
        EmptyState(text = "No bookmarks yet. Tap the star icon to save a page.")
        return
    }
    LazyColumn {
        items(bookmarks, key = { it.id }) { bookmark ->
            ListItem(
                headlineContent = { Text(bookmark.title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                supportingContent = { Text(bookmark.url, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                trailingContent = {
                    IconButton(onClick = { onRemove(bookmark.id) }) {
                        Icon(Icons.Filled.Delete, contentDescription = "Remove bookmark")
                    }
                },
                modifier = Modifier.clickable { onOpen(bookmark.url) }
            )
        }
    }
}

@Composable
private fun HistoryList(
    history: List<HistoryEntry>,
    onOpen: (String) -> Unit,
    onRemove: (String) -> Unit,
    onClear: () -> Unit
) {
    if (history.isEmpty()) {
        EmptyState(text = "Your browsing history will show up here.")
        return
    }
    Column {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.End
        ) {
            TextButton(onClick = onClear) { Text("Clear history") }
        }
        LazyColumn {
            items(history, key = { it.id }) { entry ->
                ListItem(
                    headlineContent = { Text(entry.title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                    supportingContent = { Text(entry.url, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                    trailingContent = {
                        IconButton(onClick = { onRemove(entry.id) }) {
                            Icon(Icons.Filled.Delete, contentDescription = "Remove history entry")
                        }
                    },
                    modifier = Modifier.clickable { onOpen(entry.url) }
                )
            }
        }
    }
}

@Composable
private fun SavedList(pages: List<SavedPage>, onOpen: (String) -> Unit, onRemove: (String) -> Unit) {
    if (pages.isEmpty()) {
        EmptyState(text = "No saved pages. Choose \"Save page\" in the menu to keep a page for reading offline.")
        return
    }
    val dates = remember { DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT) }
    LazyColumn {
        items(pages, key = { it.id }) { page ->
            val host = runCatching { java.net.URI(page.url).host }.getOrNull() ?: page.url
            ListItem(
                headlineContent = { Text(page.title, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                supportingContent = {
                    Text("$host · ${dates.format(Date(page.savedAt))} · ${(page.bytes + 1023) / 1024} KB", maxLines = 1, overflow = TextOverflow.Ellipsis)
                },
                trailingContent = {
                    IconButton(onClick = { onRemove(page.id) }) {
                        Icon(Icons.Filled.Delete, contentDescription = "Delete saved page")
                    }
                },
                modifier = Modifier.clickable { onOpen(page.id) }
            )
        }
    }
}

@Composable
private fun EmptyState(text: String) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .padding(32.dp),
        contentAlignment = Alignment.Center
    ) {
        Text(text, style = MaterialTheme.typography.bodyMedium, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
    }
}
