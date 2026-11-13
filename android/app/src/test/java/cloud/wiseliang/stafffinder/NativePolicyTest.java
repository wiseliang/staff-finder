package cloud.wiseliang.stafffinder;
import org.junit.Test;
import static org.junit.Assert.*;
public class NativePolicyTest {
    @Test public void ownOriginAndNamespaceOnly() {
        assertTrue(UrlPolicy.isInternal("https://wiseliang.cloud/staff-finder/"));
        assertTrue(UrlPolicy.isInternal("https://wiseliang.cloud:443/staff-finder/?view=people"));
        for (String url : new String[]{"http://wiseliang.cloud/staff-finder/","https://wiseliang.cloud.evil/staff-finder/","https://wiseliang.cloud:8443/staff-finder/","https://name@wiseliang.cloud/staff-finder/","https://wiseliang.cloud/other/","https://wiseliang.cloud/staff-finder/../other","https://wiseliang.cloud/staff-finder/%2e%2e/other","javascript:alert(1)","file:///data/local/", "content://secret", "garbage"}) assertFalse(url,UrlPolicy.isInternal(url));
    }
    @Test public void downloadsAreDocumentsNotExecutables() {
        assertEquals("班级导入模板.xlsx",DownloadPolicy.safeName("班级导入模板.xlsx"));
        assertEquals("text/csv",DownloadPolicy.mime("人员.csv"));
        assertFalse(DownloadPolicy.safeName("../../export.csv").contains("/"));
        try {DownloadPolicy.safeName("update.apk");fail();} catch(IllegalArgumentException expected) {}
        assertTrue(DownloadPolicy.safeName(new String(new char[150]).replace('\0','a')+".csv").length()<=120);
    }
    @Test public void externalSchemesStayOutsideApp() {
        assertTrue(UrlPolicy.isExternalWeb("https://console.cloud.tencent.com/iai/"));
        assertFalse(UrlPolicy.isExternalWeb("intent://secret"));
        assertFalse(UrlPolicy.isExternalWeb("javascript:alert(1)"));
    }
}
