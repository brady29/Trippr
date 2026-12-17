package ca.gadaboo.app;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import com.getcapacitor.BridgeActivity;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.URLEncoder;
import java.util.ArrayList;

/**
 * Replaces android/app/src/main/java/ca/gadaboo/app/MainActivity.java after `npx cap add android`.
 *
 * Something shared into Gadaboo (AndroidManifest.share.xml) opens the web app's /share page:
 * - text and links go in the address (/share?text=...&title=...);
 * - photos and PDFs (up to 3, 10 MB each) are handed to the page as base64 with a "gadaboo:shared-files" event,
 *   which /share listens for (lib/native.ts onHandedFiles).
 */
public class MainActivity extends BridgeActivity {
    private static final String SITE = "https://gadaboo.ca";
    private static final int MAX_FILES = 3;
    private static final int MAX_BYTES = 10 * 1024 * 1024;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        handleShare(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleShare(intent);
    }

    private void handleShare(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) return;
        try {
            StringBuilder url = new StringBuilder(SITE + "/share?");
            String text = intent.getStringExtra(Intent.EXTRA_TEXT);
            String title = intent.getStringExtra(Intent.EXTRA_SUBJECT);
            if (text != null) url.append("text=").append(URLEncoder.encode(cap(text), "UTF-8")).append("&");
            if (title != null) url.append("title=").append(URLEncoder.encode(cap(title), "UTF-8")).append("&");
            ArrayList<Uri> uris = new ArrayList<>();
            if (Intent.ACTION_SEND.equals(action)) {
                Uri one = intent.getParcelableExtra(Intent.EXTRA_STREAM);
                if (one != null) uris.add(one);
            } else {
                ArrayList<Uri> many = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (many != null) uris.addAll(many);
            }
            final String files = filesJson(uris);
            final String target = url.toString();
            getBridge().getWebView().post(() -> {
                getBridge().getWebView().loadUrl(target);
                if (files != null) {
                    // Handed over once the page has loaded and is listening.
                    getBridge().getWebView().postDelayed(
                        () -> getBridge().getWebView().evaluateJavascript(
                            "window.dispatchEvent(new CustomEvent('gadaboo:shared-files',{detail:" + files + "}))", null),
                        1500);
                }
            });
        } catch (Exception ignored) {
            // A share that can't be read just opens the app.
        }
    }

    private String filesJson(ArrayList<Uri> uris) {
        if (uris.isEmpty()) return null;
        StringBuilder json = new StringBuilder("[");
        int count = 0;
        for (Uri uri : uris) {
            if (count >= MAX_FILES) break;
            try (InputStream in = getContentResolver().openInputStream(uri)) {
                if (in == null) continue;
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) {
                    out.write(buf, 0, n);
                    if (out.size() > MAX_BYTES) break;
                }
                if (out.size() > MAX_BYTES) continue;
                String type = getContentResolver().getType(uri);
                if (count > 0) json.append(",");
                json.append("{\"type\":\"").append(type == null ? "application/octet-stream" : type)
                    .append("\",\"data\":\"").append(Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)).append("\"}");
                count++;
            } catch (Exception ignored) {
                // Skip a file that can't be read.
            }
        }
        json.append("]");
        return count > 0 ? json.toString() : null;
    }

    private static String cap(String s) {
        return s.length() > 2000 ? s.substring(0, 2000) : s;
    }
}
