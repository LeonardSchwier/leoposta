plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}
android {
    namespace = "org.schwier.leoposta"
    compileSdk = 36
    ndkVersion = "28.2.13676358"
    if (providers.gradleProperty("leopostaReleaseTests").getOrElse("false").toBooleanStrict()) {
        testBuildType = "release"
    }
    defaultConfig {
        applicationId = "org.schwier.leoposta"
        minSdk = 29
        ndk { abiFilters += listOf("arm64-v8a", "x86_64") }
        targetSdk = 36
        versionCode = 20
        versionName = "0.3.17-dev"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    buildFeatures { compose = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    sourceSets["main"].jniLibs.srcDir(layout.buildDirectory.dir("native"))
    packaging.resources.excludes += "META-INF/versions/9/OSGI-INF/MANIFEST.MF"
    packaging.resources.merges += setOf("META-INF/LICENSE.txt", "META-INF/NOTICE.txt", "META-INF/LICENSE.md", "META-INF/NOTICE.md")
}
kotlin { jvmToolchain(17) }
dependencies {
    implementation(platform("androidx.compose:compose-bom:2025.05.01"))
    implementation("androidx.activity:activity-compose:1.10.1")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")
    implementation("com.sun.mail:android-mail:1.6.7")
    implementation("org.jsoup:jsoup:1.21.2")
    implementation("org.pgpainless:pgpainless-core:1.7.6")
    implementation("org.bouncycastle:bcpkix-jdk18on:1.80")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    testImplementation("net.sf.kxml:kxml2:2.3.0")
    testImplementation("org.json:json:20250517")
    androidTestImplementation("junit:junit:4.13.2")
    implementation("com.sun.mail:android-activation:1.6.7")
    testImplementation("junit:junit:4.13.2")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
    androidTestImplementation(platform("androidx.compose:compose-bom:2025.05.01"))
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0") { isTransitive = false }
}

val nativeCore = tasks.register<Exec>("nativeCore") {
    workingDir = rootDir
    commandLine("bash", "build-core.sh")
    inputs.files(fileTree("../../core") { exclude("target/**") }, "../build-core.sh")
    outputs.dir(layout.buildDirectory.dir("native"))
}
tasks.named("preBuild").configure { dependsOn(nativeCore) }
