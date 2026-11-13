package cloud.wiseliang.stafffinder;
import java.util.Locale;
public final class DownloadPolicy {
    public static final int MAX_BYTES = 10 * 1024 * 1024;
    private DownloadPolicy() {}
    public static String safeName(String input) {
        String value = input == null ? "导出文件.csv" : input.replaceAll("[\\\\/\\p{Cntrl}:*?\"<>|]", "_").trim();
        if (value.length() > 120) value = value.substring(value.length() - 120);
        String lower = value.toLowerCase(Locale.ROOT);
        if (!lower.endsWith(".xlsx") && !lower.endsWith(".csv")) throw new IllegalArgumentException("仅支持保存 Excel 或 CSV 文件");
        return value;
    }
    public static String mime(String name) { return name.toLowerCase(Locale.ROOT).endsWith(".xlsx") ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "text/csv"; }
}
