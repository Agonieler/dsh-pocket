package com.agonieler.dshpocket;

/** Process-wide status shared by the foreground service and the WebView shell. */
public final class RuntimeStatus {
    public static final String PHASE_IDLE = "idle";
    public static final String PHASE_EXTRACTING = "extracting";
    public static final String PHASE_STARTING = "starting";
    public static final String PHASE_READY = "ready";
    public static final String PHASE_ERROR = "error";
    public static final String PHASE_STOPPED = "stopped";

    private static final Object LOCK = new Object();
    private static final StringBuilder LOG = new StringBuilder();
    private static final int MAX_LOG_CHARS = 300_000;

    public static volatile String phase = PHASE_IDLE;
    public static volatile String message = "准备启动…";
    public static volatile int progress = -1;
    public static volatile boolean ready = false;
    public static volatile String error = null;

    private RuntimeStatus() {
    }

    public static void set(String newPhase, String newMessage, int newProgress) {
        phase = newPhase;
        message = newMessage;
        progress = newProgress;
        if (PHASE_READY.equals(newPhase)) {
            ready = true;
            error = null;
        }
        if (PHASE_ERROR.equals(newPhase)) {
            ready = false;
        }
    }

    public static void fail(String detail) {
        error = detail == null || detail.isEmpty() ? "运行环境启动失败" : detail;
        phase = PHASE_ERROR;
        ready = false;
        progress = -1;
    }

    public static void reset() {
        phase = PHASE_IDLE;
        message = "准备启动…";
        progress = -1;
        ready = false;
        error = null;
    }

    public static void appendLog(String line) {
        if (line == null) {
            return;
        }
        synchronized (LOCK) {
            LOG.append(line).append('\n');
            if (LOG.length() > MAX_LOG_CHARS) {
                LOG.delete(0, LOG.length() - MAX_LOG_CHARS);
            }
        }
    }

    public static String tailLog(int maxChars) {
        synchronized (LOCK) {
            int length = LOG.length();
            if (length <= maxChars) {
                return LOG.toString();
            }
            return LOG.substring(length - maxChars);
        }
    }
}
