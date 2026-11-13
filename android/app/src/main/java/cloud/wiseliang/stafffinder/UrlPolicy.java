package cloud.wiseliang.stafffinder;
import java.net.URI;
public final class UrlPolicy {
    public static final String ORIGIN = "https://wiseliang.cloud";
    public static final String START_URL = ORIGIN + "/staff-finder/";
    private UrlPolicy() {}
    public static boolean isInternal(String raw) {
        try { URI u = new URI(raw); String p = u.getPath(); if (p == null || p.contains("\\") || !p.equals(new URI(null,null,p,null).normalize().getPath())) return false; return "https".equalsIgnoreCase(u.getScheme()) && "wiseliang.cloud".equalsIgnoreCase(u.getHost()) && (u.getPort() == -1 || u.getPort() == 443) && u.getUserInfo() == null && u.getPath() != null && u.normalize().getPath().startsWith("/staff-finder/"); }
        catch (Exception ignored) { return false; }
    }
    public static boolean isExternalWeb(String raw) {
        try { URI u = new URI(raw); return ("https".equalsIgnoreCase(u.getScheme()) || "http".equalsIgnoreCase(u.getScheme())) && u.getHost() != null && u.getUserInfo() == null; }
        catch (Exception ignored) { return false; }
    }
}
