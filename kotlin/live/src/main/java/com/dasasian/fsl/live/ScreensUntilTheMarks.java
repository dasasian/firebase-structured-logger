package com.dasasian.fsl.live;

import com.dasasian.fsl.FSLClient;
import com.dasasian.fsl.NamedScreen;
import java.util.List;

/**
 * Shows a screen as the marks will, until the library has them (#161, part 3). It is Java because
 * what it calls is internal to the library, which Kotlin holds to and Java does not.
 */
final class ScreensUntilTheMarks {
    private Object shown;

    void show(String name) {
        FSLClient client = FSLClient.Companion.getShared();
        if (shown != null) client.screenDisappeared(shown);
        shown = new Object();
        client.screenAppeared(shown, new NamedScreen(name, null, null), List.of(), false);
    }
}
