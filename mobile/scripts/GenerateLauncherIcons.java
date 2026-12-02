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
                + "    <solid android:color=\"" + bgHex + "\" />\n"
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
        // Centered at (568,529) with scale 0.084 so ear tips stay <= 30.7dp inside the 33dp (66dp diameter) safe circle.
        return "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n"
                + "<vector xmlns:android=\"http://schemas.android.com/apk/res/android\"\n"
                + "    android:width=\"108dp\"\n"
                + "    android:height=\"108dp\"\n"
                + "    android:viewportWidth=\"108\"\n"
                + "    android:viewportHeight=\"108\">\n"
                + "    <group android:translateX=\"6.3\" android:translateY=\"9.6\" android:scaleX=\"0.084\" android:scaleY=\"0.084\">\n"
                + "        <path android:fillColor=\"#000000\" android:fillType=\"evenOdd\"\n"
                + "            android:pathData=\"M302,360 L358,230 L470,308 C498,299 526,294 556,294 C586,294 614,299 642,308 L754,230 L810,360 L810,574 C810,725 697,828 556,828 C415,828 302,725 302,574 Z"
                + " M428,411 A19,19 0 1,0 428,449 A19,19 0 1,0 428,411 Z"
                + " M684,411 A19,19 0 1,0 684,449 A19,19 0 1,0 684,411 Z\" />\n"
                + "        <path android:strokeColor=\"#000000\" android:strokeWidth=\"48\" android:strokeLineCap=\"round\"\n"
                + "            android:pathData=\"M755,700 C841,715 874,650 831,597\" />\n"
                + "    </group>\n"
                + "</vector>\n";
    }

    private static BufferedImage renderAdaptiveForeground(int size) {
        BufferedImage img = new BufferedImage(size, size, BufferedImage.TYPE_INT_ARGB);
        Graphics2D g = prepareGraphics(img);
        // Max ear tip radius at scale=(size*0.50)/620 is 31.8dp < 33dp (66dp safe circle), zero clipping on any launcher mask.
        double scale = (size * 0.50) / 620.0;
        double cx = 568.0, cy = 529.0; // visual center of cat head + right tail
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
        g.setColor(Color.decode(bgHex));
        g.fill(clip);
        g.setColor(new Color(0xD9, 0xD9, 0xDE));
        g.setStroke(new BasicStroke((float) Math.max(1.0, size * 0.012)));
        g.draw(clip);
        g.setClip(clip);

        double scale = (size * (round ? 0.66 : 0.72)) / 620.0;
        double cx = 568.0, cy = 529.0;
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

        // Cat silhouette from app-icon.svg line 4
        Path2D.Double body = new Path2D.Double();
        body.moveTo(302, 360);
        body.lineTo(358, 230);
        body.lineTo(470, 308);
        body.curveTo(498, 299, 526, 294, 556, 294);
        body.curveTo(586, 294, 614, 299, 642, 308);
        body.lineTo(754, 230);
        body.lineTo(810, 360);
        body.lineTo(810, 574);
        body.curveTo(810, 725, 697, 828, 556, 828);
        body.curveTo(415, 828, 302, 725, 302, 574);
        body.closePath();
        g.setColor(dark);
        g.fill(body);

        // Tail from app-icon.svg line 9
        Path2D.Double tail = new Path2D.Double();
        tail.moveTo(755, 700);
        tail.curveTo(841, 715, 874, 650, 831, 597);
        g.setStroke(new BasicStroke(48f, BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
        g.draw(tail);

        // Download arrow from app-icon.svg line 5
        g.setColor(light);
        g.setStroke(new BasicStroke(58f, BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
        g.draw(new Line2D.Double(556, 392, 556, 610));
        Path2D.Double chevron = new Path2D.Double();
        chevron.moveTo(470, 528);
        chevron.lineTo(556, 614);
        chevron.lineTo(642, 528);
        g.draw(chevron);

        // Accent bar from app-icon.svg line 6
        g.setColor(blue);
        g.draw(new Line2D.Double(445, 694, 667, 694));

        // Eyes from app-icon.svg lines 7-8
        g.setColor(light);
        g.fill(new Ellipse2D.Double(428 - 19, 430 - 19, 38, 38));
        g.fill(new Ellipse2D.Double(684 - 19, 430 - 19, 38, 38));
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
