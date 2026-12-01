package com.agonieler.dshpocket;

import android.content.Context;
import android.content.res.AssetFileDescriptor;
import android.system.Os;
import android.util.Log;

import org.apache.commons.compress.archivers.tar.TarArchiveEntry;
import org.apache.commons.compress.archivers.tar.TarArchiveInputStream;
import org.apache.commons.compress.compressors.gzip.GzipCompressorInputStream;
import org.apache.commons.io.input.CountingInputStream;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;

/**
 * Owns the on-device Linux environment: asset extraction, proot launch and
 * the small amount of state the native shell reads back from the guest.
 */
public final class RuntimeManager {
    public static final int PANEL_PORT = 7080;
    public static final String PANEL_URL = "http://127.0.0.1:" + PANEL_PORT + "/";

    private static final String TAG = "DshPocket";
    private static final Object LOG_LOCK = new Object();
    private static final long MAX_LOG_BYTES = 4L * 1024 * 1024;

    public interface ProgressListener {
        void onProgress(int percent, String message);
    }

    private RuntimeManager() {
    }

    public static File rootfsDir(Context context) {
        return new File(context.getFilesDir(), "rootfs");
    }

    public static File runtimeBinDir(Context context) {
        return new File(context.getFilesDir(), "bin");
    }

    public static File runtimeTmpDir(Context context) {
        return new File(context.getFilesDir(), "tmp");
    }

    public static File runtimeLogFile(Context context) {
        return new File(context.getFilesDir(), "logs/runtime.log");
    }

    private static File rootfsArchive(Context context) {
        return new File(context.getFilesDir(), "rootfs.tar.gz");
    }

    public static boolean isPrepared(Context context) {
        return new File(rootfsDir(context), ".ready").isFile();
    }

    public static void ensureRootfs(Context context, ProgressListener listener) throws IOException {
        File root = rootfsDir(context);
        File ready = new File(root, ".ready");
        if (ready.isFile()) {
            listener.onProgress(100, "运行环境已就绪");
            return;
        }
        if (root.isDirectory()) {
            deleteRecursively(root);
        }
        if (!root.isDirectory() && !root.mkdirs()) {
            throw new IOException("无法创建运行目录: " + root);
        }

        File archive = rootfsArchive(context);
        if (!archive.isFile() || archive.length() == 0) {
            copyAsset(context, "rootfs.tar.gz", archive, listener);
        }
        listener.onProgress(35, "正在解压 Linux 运行环境…");
        extractArchive(archive, root, listener);
        if (!ready.exists() && !ready.createNewFile()) {
            throw new IOException("无法写入运行环境标记");
        }
        //noinspection ResultOfMethodCallIgnored
        archive.delete();
        listener.onProgress(100, "运行环境已就绪");
    }

    private static void copyAsset(Context context, String assetName, File target, ProgressListener listener)
            throws IOException {
        long total = 0;
        try (AssetFileDescriptor descriptor = context.getAssets().openFd(assetName)) {
            total = descriptor.getLength();
        } catch (IOException ignored) {
            // Some packagings cannot provide an fd; fall back to stream-only.
        }
        File parent = target.getParentFile();
        if (parent != null && !parent.isDirectory() && !parent.mkdirs()) {
            throw new IOException("无法创建目录: " + parent);
        }
        File part = new File(target.getPath() + ".part");
        long copied = 0;
        long lastReport = 0;
        try (InputStream input = context.getAssets().open(assetName);
             OutputStream output = new BufferedOutputStream(new FileOutputStream(part), 128 * 1024)) {
            byte[] buffer = new byte[128 * 1024];
            int read;
            while ((read = input.read(buffer)) != -1) {
                output.write(buffer, 0, read);
                copied += read;
                if (copied - lastReport > 2L * 1024 * 1024) {
                    lastReport = copied;
                    int percent = total > 0 ? (int) Math.min(34, 34 * copied / total) : -1;
                    listener.onProgress(percent, "正在复制运行环境…");
                }
            }
        }
        if (target.exists() && !target.delete()) {
            throw new IOException("无法覆盖旧的运行环境包");
        }
        if (!part.renameTo(target)) {
            throw new IOException("无法保存运行环境包");
        }
    }

    private static void extractArchive(File archive, File root, ProgressListener listener) throws IOException {
        File canonicalRoot = root.getCanonicalFile();
        long archiveLength = Math.max(1, archive.length());
        int entries = 0;
        byte[] buffer = new byte[64 * 1024];
        try (CountingInputStream counting = new CountingInputStream(
                new BufferedInputStream(new FileInputStream(archive), 128 * 1024));
             GzipCompressorInputStream gzip = new GzipCompressorInputStream(counting);
             TarArchiveInputStream tar = new TarArchiveInputStream(gzip)) {
            TarArchiveEntry entry;
            while ((entry = tar.getNextTarEntry()) != null) {
                String name = entry.getName();
                while (name.startsWith("/")) {
                    name = name.substring(1);
                }
                if (name.isEmpty()) {
                    continue;
                }
                File output = new File(root, name);
                File canonicalOutput = output.getCanonicalFile();
                if (!canonicalOutput.equals(canonicalRoot)
                        && !canonicalOutput.getPath().startsWith(canonicalRoot.getPath() + File.separator)) {
                    continue;
                }
                if (entry.isDirectory()) {
                    if (!output.isDirectory() && !output.mkdirs() && !output.isDirectory()) {
                        throw new IOException("无法创建目录: " + output);
                    }
                    output.setReadable(true, false);
                    output.setWritable(true, false);
                    output.setExecutable(true, false);
                    continue;
                }
                File parent = output.getParentFile();
                if (parent != null && !parent.isDirectory() && !parent.mkdirs() && !parent.isDirectory()) {
                    throw new IOException("无法创建目录: " + parent);
                }
                if (output.exists() && !output.delete()) {
                    throw new IOException("无法覆盖文件: " + output);
                }
                if (entry.isSymbolicLink()) {
                    try {
                        Os.symlink(entry.getLinkName(), output.getAbsolutePath());
                    } catch (Exception error) {
                        throw new IOException("无法创建符号链接: " + output, error);
                    }
                } else if (entry.isLink()) {
                    File target = new File(root, entry.getLinkName());
                    copyFile(target, output);
                } else {
                    try (OutputStream stream = new BufferedOutputStream(new FileOutputStream(output), 64 * 1024)) {
                        int read;
                        while ((read = tar.read(buffer)) != -1) {
                            stream.write(buffer, 0, read);
                        }
                    }
                    output.setReadable(true, false);
                    output.setWritable(true, false);
                    if ((entry.getMode() & 0111) != 0) {
                        output.setExecutable(true, false);
                    }
                }
                entries++;
                if (entries % 150 == 0) {
                    int percent = 35 + (int) Math.min(60.0,
                            60.0 * counting.getByteCount() / archiveLength);
                    listener.onProgress(percent, "正在解压 Linux 运行环境…");
                }
            }
        }
    }

    private static void deleteRecursively(File file) {
        if (Files.isSymbolicLink(file.toPath())) {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
            return;
        }
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) {
                deleteRecursively(child);
            }
        }
        //noinspection ResultOfMethodCallIgnored
        file.delete();
    }

    private static void copyFile(File source, File target) throws IOException {
        try (InputStream input = new FileInputStream(source);
             OutputStream output = new BufferedOutputStream(new FileOutputStream(target), 64 * 1024)) {
            byte[] buffer = new byte[64 * 1024];
            int read;
            while ((read = input.read(buffer)) != -1) {
                output.write(buffer, 0, read);
            }
        }
        target.setReadable(true, false);
        target.setWritable(true, false);
    }

    public static Process startPanel(Context context) throws IOException {
        File root = rootfsDir(context);
        File binDir = runtimeBinDir(context);
        File tmpDir = runtimeTmpDir(context);
        if (!binDir.isDirectory() && !binDir.mkdirs()) {
            throw new IOException("无法创建 bin 目录");
        }
        if (!tmpDir.isDirectory() && !tmpDir.mkdirs()) {
            throw new IOException("无法创建 tmp 目录");
        }

        File proot = new File(binDir, "proot");
        File loader = new File(binDir, "loader");
        copyNative(context, "libproot.so", proot);
        copyNative(context, "libprootloader.so", loader);

        List<String> command = new ArrayList<>();
        command.add(proot.getAbsolutePath());
        command.add("--kill-on-exit");
        command.add("--link2symlink");
        command.add("-0");
        command.add("-r");
        command.add(root.getAbsolutePath());
        command.add("-b");
        command.add("/dev");
        command.add("-b");
        command.add("/proc");
        command.add("-b");
        command.add("/sys");
        if (new File("/storage/emulated/0").isDirectory()) {
            command.add("-b");
            command.add("/storage/emulated/0:/mnt/phone");
        }
        command.add("-w");
        command.add("/root");
        command.add("/usr/bin/env");
        command.add("-i");
        command.add("HOME=/root");
        command.add("PATH=/opt/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin");
        command.add("TERM=xterm-256color");
        command.add("LANG=C.UTF-8");
        command.add("TZ=Asia/Shanghai");
        command.add("DSH_POCKET_APP=1");
        command.add("/bin/bash");
        command.add("-lc");
        command.add("exec /usr/local/bin/dsh-mobile panel --foreground --host 127.0.0.1 --port " + PANEL_PORT);

        ProcessBuilder builder = new ProcessBuilder(command);
        builder.directory(root);
        builder.redirectErrorStream(true);
        builder.environment().put("PROOT_TMP_DIR", tmpDir.getAbsolutePath());
        builder.environment().put("PROOT_LOADER", loader.getAbsolutePath());
        builder.environment().put("PROOT_NO_SECCOMP", "1");

        Log.i(TAG, "starting: " + String.join(" ", command));
        Process process = builder.start();
        pumpLogs(context, process);
        return process;
    }

    private static void copyNative(Context context, String name, File target) throws IOException {
        File source = new File(context.getApplicationInfo().nativeLibraryDir, name);
        if (!source.isFile()) {
            throw new IOException("安装包缺少 " + name + "，请安装 arm64-v8a 版本");
        }
        if (target.isFile() && target.length() == source.length()) {
            if (!target.setExecutable(true, false)) {
                throw new IOException("无法设置执行权限: " + target);
            }
            return;
        }
        File parent = target.getParentFile();
        if (parent != null && !parent.isDirectory() && !parent.mkdirs()) {
            throw new IOException("无法创建目录: " + parent);
        }
        try (InputStream input = new FileInputStream(source);
             OutputStream output = new BufferedOutputStream(new FileOutputStream(target), 64 * 1024)) {
            byte[] buffer = new byte[64 * 1024];
            int read;
            while ((read = input.read(buffer)) != -1) {
                output.write(buffer, 0, read);
            }
        }
        if (!target.setExecutable(true, false)) {
            throw new IOException("无法设置执行权限: " + target);
        }
    }

    private static void pumpLogs(Context context, Process process) {
        Thread thread = new Thread(() -> {
            try (BufferedReader reader = new BufferedReader(
                    new InputStreamReader(process.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = reader.readLine()) != null) {
                    RuntimeStatus.appendLog(line);
                    appendLogFile(context, line);
                    Log.i(TAG, line);
                }
            } catch (IOException ignored) {
                // Process exit closes the stream; nothing useful to report here.
            }
        }, "dsh-runtime-log");
        thread.setDaemon(true);
        thread.start();
    }

    private static void appendLogFile(Context context, String line) {
        synchronized (LOG_LOCK) {
            File file = runtimeLogFile(context);
            File parent = file.getParentFile();
            if (parent != null && !parent.isDirectory()) {
                //noinspection ResultOfMethodCallIgnored
                parent.mkdirs();
            }
            if (file.length() > MAX_LOG_BYTES) {
                File old = new File(parent, "runtime.old.log");
                //noinspection ResultOfMethodCallIgnored
                old.delete();
                //noinspection ResultOfMethodCallIgnored
                file.renameTo(old);
            }
            try (OutputStream output = new FileOutputStream(file, true)) {
                output.write((line + "\n").getBytes(StandardCharsets.UTF_8));
            } catch (IOException ignored) {
            }
        }
    }

    public static boolean panelReady() {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(
                    "http://127.0.0.1:" + PANEL_PORT + "/api/health").openConnection();
            connection.setConnectTimeout(800);
            connection.setReadTimeout(800);
            connection.setUseCaches(false);
            return connection.getResponseCode() == 200;
        } catch (IOException error) {
            return false;
        } finally {
            if (connection != null) {
                connection.disconnect();
            }
        }
    }

    public static String readEngineUrl(Context context) {
        File state = new File(rootfsDir(context), "root/.dsh-pocket/run/engine.json");
        if (!state.isFile()) {
            return null;
        }
        try {
            String text = readSmallFile(state, 64 * 1024);
            return new JSONObject(text).optString("url", null);
        } catch (Exception error) {
            return null;
        }
    }

    private static String readSmallFile(File file, int maxBytes) throws IOException {
        try (FileInputStream input = new FileInputStream(file)) {
            byte[] buffer = new byte[maxBytes];
            int length = input.read(buffer);
            if (length <= 0) {
                return "";
            }
            return new String(buffer, 0, length, StandardCharsets.UTF_8);
        }
    }

    public static String tailLog(Context context, int maxChars) {
        File file = runtimeLogFile(context);
        if (!file.isFile()) {
            return RuntimeStatus.tailLog(maxChars);
        }
        try (RandomAccessFile random = new RandomAccessFile(file, "r")) {
            long length = random.length();
            long start = Math.max(0, length - maxChars);
            byte[] buffer = new byte[(int) (length - start)];
            random.seek(start);
            random.readFully(buffer);
            return new String(buffer, StandardCharsets.UTF_8);
        } catch (IOException error) {
            return RuntimeStatus.tailLog(maxChars);
        }
    }

    public static void stop(Process process) {
        if (process == null) {
            return;
        }
        process.destroy();
        try {
            if (!process.waitFor(5, TimeUnit.SECONDS)) {
                process.destroyForcibly();
            }
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            process.destroyForcibly();
        }
    }
}
