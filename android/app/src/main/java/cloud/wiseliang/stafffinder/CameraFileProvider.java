package cloud.wiseliang.stafffinder;
import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileNotFoundException;
public final class CameraFileProvider extends ContentProvider {
    @Override public boolean onCreate() { return true; }
    private File file(Uri uri) throws FileNotFoundException {
        String name = uri.getLastPathSegment();
        if (name == null || !name.matches("capture_[a-f0-9-]+\\.jpg")) throw new FileNotFoundException("Invalid camera file");
        return new File(new File(getContext().getCacheDir(), "camera"), name);
    }
    @Override public String getType(Uri uri) { return "image/jpeg"; }
    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        int flags = "r".equals(mode) ? ParcelFileDescriptor.MODE_READ_ONLY : ParcelFileDescriptor.MODE_READ_WRITE;
        return ParcelFileDescriptor.open(file(uri), flags);
    }
    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] args, String order) {
        String[] names = projection == null ? new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE} : projection;
        MatrixCursor result = new MatrixCursor(names);
        try { File f = file(uri); Object[] values = new Object[names.length]; for (int i = 0; i < names.length; i++) { if (OpenableColumns.DISPLAY_NAME.equals(names[i])) values[i] = f.getName(); else if (OpenableColumns.SIZE.equals(names[i])) values[i] = f.length(); } result.addRow(values); }
        catch (FileNotFoundException ignored) {}
        return result;
    }
    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String where, String[] args) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String where, String[] args) { throw new UnsupportedOperationException(); }
}
