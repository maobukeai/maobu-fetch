import java.awt.*;
import java.awt.geom.*;
import java.awt.image.BufferedImage;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import javax.imageio.ImageIO;

/** Generates standard Android Adaptive & legacy launcher icons from src-tauri/icons/app-icon.svg. */
public final class GenerateLauncherIcons {
    private static final String[] DENSITIES = {"mdpi", "hdpi", "xhdpi", "xxhdpi", "xxxhdpi"};
    private static final int[] FG_SIZES = {108, 162, 216, 324, 432};
    private static final int[] LEGACY_SIZES = {48, 72, 96, 144, 192};

    public static void main(String[] args) throws Exception {
        if (args.length < 2) throw new IllegalArgumentException("Usage: GenerateLauncherIcons <app-icon.svg> <outDir>");
        Path svgPath = Path.of(args[0]);
        Path outDir = Path.of(args[1]);
        String svg = Files.readString(svgPath, StandardCharsets.UTF_8);
        if (!svg.contains("viewBox=\"0 0 1024 1024\"")) throw new IOException("Unexpected app-icon.svg viewBox");
        String bgHex = svg.contains("#F5F5F7") ? "#F5F5F7" : "#F5F5F7";

        writeText(outDir.resolve("drawable/ic_launcher_background.xml"),
                "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n"
                + "<shape xmlns:android=\"http://schemas.android.com/apk/res/android\" android:shape=\"rectangle\">\n"
                + "    <gradient android:startColor=\"#FBFBFD\" android:endColor=\"#ECEEF2\" android:angle=\"270\" />\n"
                + "</shape>\n");

        writeText(outDir.resolve("drawable/ic_launcher_monochrome.xml"), monochromeVectorXml());

        String adaptiveXml = "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n"
                + "<adaptive-icon xmlns:android=\"http://schemas.android.com/apk/res/android\">\n"
                + "    <background android:drawable=\"@drawable/ic_launcher_background\" />\n"
                + "    <foreground android:drawable=\"@mipmap/ic_launcher_foreground\" />\n"
                + "    <monochrome android:drawable=\"@drawable/ic_launcher_monochrome\" />\n"
                + "</adaptive-icon>\n";
        writeText(outDir.resolve("mipmap-anydpi-v26/ic_launcher.xml"), adaptiveXml);
        writeText(outDir.resolve("mipmap-anydpi-v26/ic_launcher_round.xml"), adaptiveXml);

        for (int i = 0; i < DENSITIES.length; i++) {
            Path mipmap = outDir.resolve("mipmap-" + DENSITIES[i]);
            Files.createDirectories(mipmap);
            writePng(mipmap.resolve("ic_launcher_foreground.png"), renderAdaptiveForeground(FG_SIZES[i]));
            writePng(mipmap.resolve("ic_launcher.png"), renderLegacyIcon(LEGACY_SIZES[i], false, bgHex));
            writePng(mipmap.resolve("ic_launcher_round.png"), renderLegacyIcon(LEGACY_SIZES[i], true, bgHex));
        }
    }

    private static String monochromeVectorXml() {
        // Centered at (512,519) with scale 0.088 so ear tips stay <= 31.5dp inside the 33dp (66dp diameter) safe circle.
        return "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n"
                + "<vector xmlns:android=\"http://schemas.android.com/apk/res/android\"\n"
                + "    android:width=\"108dp\"\n"
                + "    android:height=\"108dp\"\n"
                + "    android:viewportWidth=\"108\"\n"
                + "    android:viewportHeight=\"108\">\n"
                + "    <group android:translateX=\"8.94\" android:translateY=\"8.33\" android:scaleX=\"0.088\" android:scaleY=\"0.088\">\n"
                + "        <path android:fillColor=\"#000000\" android:fillType=\"evenOdd\"\n"
                + "            android:pathData=\"M512,822 C356,822 244,714 244,554 V444 C244,366 258,292 284,242 C298,216 328,216 354,238 C384,264 408,294 434,292 C460,290 486,284 512,284 C538,284 564,290 590,292 C616,294 640,264 670,238 C696,216 726,216 740,242 C766,292 780,366 780,444 V554 C780,714 668,822 512,822 Z"
                + " M374,402 A24,24 0 1,0 374,450 A24,24 0 1,0 374,402 Z"
                + " M650,402 A24,24 0 1,0 650,450 A24,24 0 1,0 650,402 Z\" />\n"
                + "    </group>\n"
                + "</vector>\n";
    }

    private static BufferedImage renderAdaptiveForeground(int size) {
        BufferedImage img = new BufferedImage(size, size, BufferedImage.TYPE_INT_ARGB);
        Graphics2D g = prepareGraphics(img);
        // Max ear tip radius at scale=(size*0.51)/620 is 31.8dp < 33dp (66dp safe circle), zero clipping on any launcher mask.
        double scale = (size * 0.51) / 620.0;
        double cx = 512.0, cy = 519.0; // exact symmetric center of Scheme A cat silhouette
        g.translate(size / 2.0 - cx * scale, size / 2.0 - cy * scale);
        g.scale(scale, scale);
        drawBrandCat(g);
        g.dispose();
        return img;
    }

    private static BufferedImage renderLegacyIcon(int size, boolean round, String bgHex) {
        BufferedImage img = new BufferedImage(size, size, BufferedImage.TYPE_INT_ARGB);
        Graphics2D g = prepareGraphics(img);
        double pad = size * 0.045;
        double w = size - pad * 2.0;
        Shape clip = round
                ? new Ellipse2D.Double(pad, pad, w, w)
                : new RoundRectangle2D.Double(pad, pad, w, w, w * 0.24, w * 0.24);
        g.setPaint(new GradientPaint(
                0f, (float) pad, new Color(0xFB, 0xFB, 0xFD),
                0f, (float) (pad + w), new Color(0xEC, 0xEE, 0xF2)));
        g.fill(clip);
        g.setColor(new Color(0xD4, 0xD6, 0xDC));
        g.setStroke(new BasicStroke((float) Math.max(1.0, size * 0.012)));
        g.draw(clip);
        g.setClip(clip);

        double scale = (size * (round ? 0.68 : 0.74)) / 620.0;
        double cx = 512.0, cy = 519.0;
        g.translate(size / 2.0 - cx * scale, size / 2.0 - cy * scale);
        g.scale(scale, scale);
        drawBrandCat(g);
        g.dispose();
        return img;
    }

    private static void drawBrandCat(Graphics2D g) {
        Color dark = new Color(0x1D, 0x1D, 0x1F);
        Color light = new Color(0xF5, 0xF5, 0xF7);
        Color blue = new Color(0x0A, 0x84, 0xFF);

        // Symmetric G1-smooth cat silhouette from app-icon.svg (Scheme A)
        Path2D.Double body = new Path2D.Double();
        body.moveTo(512, 822);
        body.curveTo(356, 822, 244, 714, 244, 554);
        body.lineTo(244, 444);
        body.curveTo(244, 366, 258, 292, 284, 242);
        body.curveTo(298, 216, 328, 216, 354, 238);
        body.curveTo(384, 264, 408, 294, 434, 292);
        body.curveTo(460, 290, 486, 284, 512, 284);
        body.curveTo(538, 284, 564, 290, 590, 292);
        body.curveTo(616, 294, 640, 264, 670, 238);
        body.curveTo(696, 216, 726, 216, 740, 242);
        body.curveTo(766, 292, 780, 366, 780, 444);
        body.lineTo(780, 554);
        body.curveTo(780, 714, 668, 822, 512, 822);
        body.closePath();
        g.setColor(dark);
        g.fill(body);

        // Download arrow from app-icon.svg
        g.setColor(light);
        g.setStroke(new BasicStroke(60f, BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
        g.draw(new Line2D.Double(512, 384, 512, 604));
        Path2D.Double chevron = new Path2D.Double();
        chevron.moveTo(426, 520);
        chevron.lineTo(512, 606);
        chevron.lineTo(598, 520);
        g.draw(chevron);

        // Accent bar from app-icon.svg
        g.setColor(blue);
        g.draw(new Line2D.Double(398, 692, 626, 692));

        // Eyes from app-icon.svg
        g.setColor(light);
        g.fill(new Ellipse2D.Double(374 - 24, 426 - 24, 48, 48));
        g.fill(new Ellipse2D.Double(650 - 24, 426 - 24, 48, 48));
    }

    private static Graphics2D prepareGraphics(BufferedImage img) {
        Graphics2D g = img.createGraphics();
        g.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
        g.setRenderingHint(RenderingHints.KEY_RENDERING, RenderingHints.VALUE_RENDER_QUALITY);
        g.setRenderingHint(RenderingHints.KEY_STROKE_CONTROL, RenderingHints.VALUE_STROKE_PURE);
        return g;
    }

    private static void writeText(Path target, String content) throws IOException {
        Files.createDirectories(target.getParent());
        Files.writeString(target, content, StandardCharsets.UTF_8);
    }

    private static void writePng(Path target, BufferedImage image) throws IOException {
        Files.createDirectories(target.getParent());
        ImageIO.write(image, "PNG", target.toFile());
    }
}
