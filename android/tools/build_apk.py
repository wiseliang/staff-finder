#!/usr/bin/env python3
"""Build the dependency-free Android client using official SDK tools (no Gradle download required).

ANDROID_HOME must contain platforms/android-35 and build-tools/35.0.0.
STAFF_ANDROID_SIGNING_DIR points to a private persistent directory OUTSIDE this repository.
The generated private key and password are never added to the APK or Git.
"""
from pathlib import Path
import os, re, subprocess, zipfile, json, secrets, shutil, sys

android = Path(__file__).resolve().parents[1]
app = android / 'app'
settings = (app/'build.gradle').read_text()
package = re.search(r"applicationId '([^']+)'",settings)[1]
version = re.search(r"versionName '([^']+)'",settings)[1]
code = re.search(r'versionCode (\d+)',settings)[1]
compile_api = re.search(r'compileSdk (\d+)',settings)[1]
minimum = re.search(r'minSdk (\d+)',settings)[1]
target = re.search(r'targetSdk (\d+)',settings)[1]
sdk = Path(os.environ.get('ANDROID_HOME',os.environ.get('ANDROID_SDK_ROOT',''))).expanduser().resolve()
tools = sdk/'build-tools'/'35.0.0'
jar = sdk/'platforms'/('android-'+compile_api)/'android.jar'
if not jar.exists() or not (tools/'d8').exists(): sys.exit('Install Android SDK platform 35 and build-tools 35.0.0, then set ANDROID_HOME.')
private = os.environ.get('STAFF_ANDROID_SIGNING_DIR')
if not private: sys.exit('Set STAFF_ANDROID_SIGNING_DIR to a persistent private directory outside the repository.')
private = Path(private).expanduser().resolve()
if private == android or android in private.parents or android.parent == private or android.parent in private.parents: sys.exit('Signing directory must be outside the Git repository.')
private.mkdir(parents=True,exist_ok=True,mode=0o700)
credentials = private/'signing.json'
if not credentials.exists():
    credentials.write_text(json.dumps({'password':secrets.token_urlsafe(36),'alias':'stafffinder'}))
    credentials.chmod(0o600)
config=json.loads(credentials.read_text())
env=dict(os.environ,STAFF_ANDROID_STORE_PASSWORD=config['password'])
keystore=private/'staff-finder-release.p12'
def run(args,**kwargs): subprocess.run([str(a) for a in args],check=True,env=env,**kwargs)
if not keystore.exists():
    run(['keytool','-genkeypair','-keystore',keystore,'-alias',config['alias'],'-storetype','PKCS12','-storepass:env','STAFF_ANDROID_STORE_PASSWORD','-keypass:env','STAFF_ANDROID_STORE_PASSWORD','-dname','CN=Wiseliang Staff Finder, O=Wiseliang, C=CN','-validity','10000','-keyalg','RSA','-keysize','3072'])
    keystore.chmod(0o600)
work=app/'build'/'manual-release'
if work.exists():shutil.rmtree(work)
for name in ['generated','classes','dex']: (work/name).mkdir(parents=True,exist_ok=True)
import xml.etree.ElementTree as ET
ET.register_namespace('android','http://schemas.android.com/apk/res/android')
ns='{http://schemas.android.com/apk/res/android}'
manifest=ET.fromstring((app/'src/main/AndroidManifest.xml').read_text().replace('${applicationId}',package))
manifest.set('package',package);manifest.set(ns+'versionName',version);manifest.set(ns+'versionCode',code)
manifest.insert(0,ET.Element('uses-sdk',{ns+'minSdkVersion':minimum,ns+'targetSdkVersion':target}))
manifest.find('application').set(ns+'debuggable','false')
manifest_file=work/'AndroidManifest.xml';ET.ElementTree(manifest).write(manifest_file,encoding='utf-8',xml_declaration=True)
run([tools/'aapt2','compile','--dir',app/'src/main/res','-o',work/'resources.zip'])
run([tools/'aapt2','link','-o',work/'resources.apk','--manifest',manifest_file,'-I',jar,'--java',work/'generated','--auto-add-overlay','-R',work/'resources.zip','-A',app/'src/main/assets'])
build_config=work/'generated'/Path(*package.split('.'))/'BuildConfig.java';build_config.parent.mkdir(parents=True,exist_ok=True)
build_config.write_text('package '+package+'; public final class BuildConfig { public static final boolean DEBUG=false; public static final String VERSION_NAME="'+version+'"; }')
sources=list((app/'src/main/java').rglob('*.java'))+list((work/'generated').rglob('*.java'))
run(['javac','--release','8','-encoding','UTF-8','-classpath',jar,'-d',work/'classes',*sources])
classes=work/'classes.jar'
with zipfile.ZipFile(classes,'w') as z:
    for file in (work/'classes').rglob('*.class'):z.write(file,str(file.relative_to(work/'classes')))
run([tools/'d8','--release','--min-api',minimum,'--lib',jar,'--output',work/'dex',classes])
unsigned=work/'unsigned.apk';shutil.copyfile(work/'resources.apk',unsigned)
with zipfile.ZipFile(unsigned,'a') as z:
    for file in (work/'dex').glob('*.dex'):z.write(file,file.name,compress_type=zipfile.ZIP_STORED)
run([tools/'zipalign','-f','-p','4',unsigned,work/'aligned.apk'])
output=work/('staff-finder-'+version+'-release.apk')
run([tools/'apksigner','sign','--ks',keystore,'--ks-key-alias',config['alias'],'--ks-pass','env:STAFF_ANDROID_STORE_PASSWORD','--key-pass','env:STAFF_ANDROID_STORE_PASSWORD','--v1-signing-enabled','true','--v2-signing-enabled','true','--v3-signing-enabled','true','--out',output,work/'aligned.apk'])
run([tools/'apksigner','verify','--verbose','--print-certs',output])
print('Signed APK:',output)
