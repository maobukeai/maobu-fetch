import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipInputStream;

/** Release checks for the installable APK, independent of the build directory. */
class CheckPackage {
    private static final Set<String> SUPPORTED_ABIS = Set.of("arm64-v8a", "x86_64");

    public static void main(String[] args) throws IOException {
        require(args.length >= 1, "Usage: CheckPackage <apk> [abi1,abi2]");
        Set<String> expectedAbis = parseAbis(args.length >= 2 ? args[1] : "arm64-v8a,x86_64");
        try (ZipFile apk = new ZipFile(Path.of(args[0]).toFile())) {
            require(apk.getEntry("assets/index.html") != null, "Missing web entry point");
            require(apk.getEntry("assets/media-probe.js") != null, "Missing media page reader");
            require(apk.getEntry("assets/web-download-links.js") != null, "Missing webpage file link reader");
            require(apk.getEntry("assets/x-post.js") != null && apk.getEntry("assets/douyin-work.js") != null,
                    "Missing platform media reader");
            require(apk.stream().anyMatch(e -> e.getName().matches("assets/assets/[^/]+\\.js")),
                    "Missing packaged interface");
            for (String abi : expectedAbis) {
                String name = "lib/" + abi + "/libmaobu_mobile.so";
                require(apk.getEntry(name) != null, "Missing " + name);
            }
            int libraries = 0;
            for (var entries = apk.entries(); entries.hasMoreElements();) {
                ZipEntry entry = entries.nextElement();
                try (var stream = apk.getInputStream(entry)) {
                    libraries += verifyEntry(entry.getName(), stream, false, expectedAbis);
                }
            }
            System.out.println("Verified " + libraries + " ELF libraries, ABIs " + expectedAbis + " and local assets.");
        }
    }

    private static Set<String> parseAbis(String raw) throws IOException {
        Set<String> abis = new LinkedHashSet<>();
        for (String part : raw.split(",")) {
            String trimmed = part.trim();
            if (trimmed.isEmpty()) continue;
            require(SUPPORTED_ABIS.contains(trimmed), "Unsupported expected ABI: " + trimmed);
            abis.add(trimmed);
        }
        require(!abis.isEmpty(), "Expected at least one ABI");
        return abis;
    }

    private static int verifyEntry(String name, InputStream input, boolean nested, Set<String> expectedAbis) throws IOException {
        String path = name.toLowerCase(Locale.ROOT);
        String base = path.substring(path.lastIndexOf('/') + 1);
        require(!base.equals("version-control-info.textproto"), "Unexpected VCS metadata");
        require(!base.matches(".*\\.(exe|db|torrent|jks|p12)") &&
                !base.matches("(yt[-_]dlp|ffmpeg|ffprobe)([.-].*)?") && !path.contains("/yt_dlp/"),
                "Unexpected packaged file: " + name);
        if (base.endsWith(".so")) {
            String abi = path.contains("arm64-v8a") ? "arm64-v8a" : path.contains("x86_64") ? "x86_64" : "";
            int machine = "arm64-v8a".equals(abi) ? 183 : "x86_64".equals(abi) ? 62 : 0;
            require(machine != 0, "Unknown ABI for " + name);
            require(expectedAbis.contains(abi), "Unexpected ABI " + abi + " in slim APK: " + name);
            verifyElf(input.readAllBytes(), machine, name);
            return 1;
        }
        if (nested || !path.startsWith("assets/chaquopy/") ||
                !(path.endsWith(".imy") || path.endsWith(".zip"))) return 0;
        int libraries = 0;
        try (var zip = new ZipInputStream(input)) {
            for (ZipEntry entry; (entry = zip.getNextEntry()) != null;) {
                libraries += verifyEntry(name + "/" + entry.getName(), zip, true, expectedAbis);
            }
        }
        return libraries;
    }

    private static void verifyElf(byte[] bytes, int machine, String name) throws IOException {
        ByteBuffer elf = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN);
        require(bytes.length > 64 && elf.getInt(0) == 0x464c457f && elf.get(4) == 2
                && elf.getShort(18) == machine, "Unexpected ELF architecture in " + name);
        long offset = elf.getLong(32);
        int size = Short.toUnsignedInt(elf.getShort(54));
        int count = Short.toUnsignedInt(elf.getShort(56));
        require(size >= 56 && count > 0 && offset >= 64 && offset + (long)size*count <= bytes.length,
                "Invalid ELF program headers in " + name);
        boolean loaded = false;
        for (int i = 0; i < count; i++) {
            int header = Math.toIntExact(offset + (long)i*size);
            if (elf.getInt(header) != 1) continue;
            loaded = true;
            long alignment = elf.getLong(header + 48);
            long fileOffset = elf.getLong(header + 8);
            long virtualAddress = elf.getLong(header + 16);
            require(alignment >= 16384 && (alignment & (alignment - 1)) == 0
                    && ((virtualAddress - fileOffset) & (alignment - 1)) == 0,
                    "Unaligned ELF load segment in " + name);
        }
        require(loaded, "No loadable segments in " + name);
    }

    private static void require(boolean value, String error) throws IOException {
        if (!value) throw new IOException(error);
    }
}
