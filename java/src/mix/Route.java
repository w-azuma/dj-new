package mix;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * ルート探索（server/route.ts の Java 版）。出発の曲からゴールの曲まで、少しずつ変わる曲の「道」を探す。
 * 外部サービスには触れない。類似曲の取得は {@link Expander} として外から渡す。
 *
 * 考え方は TypeScript 版と同じ。
 *   ・曲どうしの距離 = タグの違い（コサイン類似度 0.7 + 上位タグの重なり 0.3）
 *   ・出発側とゴール側の両方から、類似曲をたどって道を伸ばす（双方向のビームサーチ）
 *   ・費用 = 一歩の大きさと理想の一歩との差 + 盛り上がりの形（目標のエネルギー曲線）とのずれ + 距離のばらつき
 */
final class Route {
    private Route() {}

    /** 曲の「類似曲（タグ付き）」を返す。出発側にもゴール側にも使う */
    interface Expander {
        List<Track> expand(Track t) throws Exception;
    }

    /** 盛り上がりの形 */
    enum Shape {
        SMOOTH, PEAK, VALLEY, WAVE;

        static Shape of(String s) {
            for (Shape x : values()) if (x.name().equalsIgnoreCase(s)) return x;
            return SMOOTH;
        }
    }

    /** ムードごとの、エネルギーへの寄与（高いほど、盛り上がる曲） */
    private static final Map<String, Double> MOOD_ENERGY = Map.of(
            "energetic", 1.0, "happy", 0.7, "dark", 0.6, "dreamy", 0.3, "sad", 0.2, "chill", 0.1);

    /** 曲どうしの距離（0 = 同じ、1 = まったく違う） */
    static double tagDistance(Track a, Track b) {
        double cos = Tags.cosine(Tags.normTags(a.tags), Tags.normTags(b.tags));
        double jac = Tags.jaccard(Tags.genreSet(a), Tags.genreSet(b));
        return 1 - (0.7 * cos + 0.3 * jac);
    }

    /** タグから推定したエネルギー。value は 0〜1、known は「ムードのタグが十分あったか」 */
    record Energy(double value, boolean known) {}

    static Energy energyOf(Track t) {
        Map<String, Double> v = Tags.moodVector(t.tags);
        double sum = 0, w = 0;
        for (Map.Entry<String, Double> e : v.entrySet()) {
            sum += MOOD_ENERGY.getOrDefault(e.getKey(), 0.5) * e.getValue();
            w += e.getValue();
        }
        return w < 0.02 ? new Energy(0.5, false) : new Energy(sum / w, true);
    }

    /** 目標のエネルギー曲線。出発（0）とゴール（steps+1）のあいだを直線でつなぎ、形に応じて山や谷を足す。長さは steps + 2 */
    static double[] targetCurve(double eStart, double eGoal, int steps, Shape shape) {
        int n = steps + 1;
        double[] out = new double[n + 1];
        for (int i = 0; i <= n; i++) {
            double x = (double) i / n;
            double base = eStart + (eGoal - eStart) * x;
            double bump;
            switch (shape) {
                case PEAK: bump = 0.3 * Math.sin(Math.PI * x); break;
                case VALLEY: bump = -0.3 * Math.sin(Math.PI * x); break;
                case WAVE: bump = 0.25 * Math.sin(2 * Math.PI * x); break;
                default: bump = 0;
            }
            out[i] = Math.max(0, Math.min(1, base + bump));
        }
        return out;
    }

    private static double std(double[] xs) {
        if (xs.length < 2) return 0;
        double sum = 0;
        for (double x : xs) sum += x;
        double m = sum / xs.length, sq = 0;
        for (double x : xs) sq += (x - m) * (x - m);
        return Math.sqrt(sq / xs.length);
    }

    /** 探索の結果 */
    static final class Result {
        List<Track> tracks;
        double[] dists;
        double[] energy;
        boolean[] energyKnown;
        double[] target;
        double cost;
        double maxHop;
        int gapIndex;
    }

    /** 一歩の費用。理想の一歩 H に近いほどよい。小さすぎる一歩（進まない）も大きすぎる一歩（つなぎにくい）も罰する */
    private static double hopCost(double d, double e, double want, double h) {
        return 3 * (d - h) * (d - h) + 0.8 * Math.abs(e - want);
    }

    private static final class Path {
        final List<Track> nodes; // origin を除く。origin から遠くなる順
        final double cost;
        final double f; // 順位づけ用（費用 + 反対側の端への近さ）

        Path(List<Track> nodes, double cost, double f) {
            this.nodes = nodes;
            this.cost = cost;
            this.f = f;
        }
    }

    /** origin から depth 曲ぶん、類似曲をたどる。positions[i] は i 曲目の目標エネルギー */
    private static List<Path> grow(Track origin, Track other, int depth, double[] positions, int beamW, Expander expand, double h) throws Exception {
        List<Path> paths = new ArrayList<>();
        paths.add(new Path(new ArrayList<>(), 0, 0));
        for (int i = 0; i < depth; i++) {
            List<Path> next = new ArrayList<>();
            for (Path p : paths) {
                Track last = p.nodes.isEmpty() ? origin : p.nodes.get(p.nodes.size() - 1);
                Set<String> used = new HashSet<>();
                used.add(origin.id);
                used.add(other.id);
                for (Track n : p.nodes) used.add(n.id);
                for (Track c : expand.expand(last)) {
                    if (used.contains(c.id)) continue;
                    double cost = p.cost + hopCost(tagDistance(last, c), energyOf(c).value(), positions[i], h);
                    List<Track> nodes = new ArrayList<>(p.nodes);
                    nodes.add(c);
                    next.add(new Path(nodes, cost, cost + 1.0 * tagDistance(c, other)));
                }
            }
            if (next.isEmpty()) return new ArrayList<>();
            next.sort(Comparator.comparingDouble((Path p) -> p.f)); // 安定ソート
            paths = new ArrayList<>(next.subList(0, Math.min(beamW, next.size())));
        }
        return paths;
    }

    /** 道を探す。道がつながらないときは null */
    static Result plan(Track start, Track goal, int steps, Shape shape, Expander expand, int beam) throws Exception {
        int beamW = beam > 0 ? beam : 4;
        double eS = energyOf(start).value(), eG = energyOf(goal).value();
        double[] target = targetCurve(eS, eG, steps, shape);
        int a = (int) Math.ceil(steps / 2.0), b = steps - a; // 前から a 曲、後ろから b 曲
        double h = tagDistance(start, goal) / (steps + 1); // 理想の一歩

        double[] fwdTargets = new double[a];
        for (int i = 0; i < a; i++) fwdTargets[i] = target[1 + i];
        List<Path> fwd = grow(start, goal, a, fwdTargets, beamW, expand, h);
        if (fwd.isEmpty()) return null;

        // 後ろ側: ゴールに隣り合う曲から順に、目標は target[steps], target[steps - 1], ...
        double[] bwdTargets = new double[b];
        for (int i = 0; i < b; i++) bwdTargets[i] = target[steps - i];
        List<Path> bwd;
        if (b > 0) bwd = grow(goal, start, b, bwdTargets, beamW, expand, h);
        else { bwd = new ArrayList<>(); bwd.add(new Path(new ArrayList<>(), 0, 0)); }
        if (bwd.isEmpty()) return null;

        Result best = null;
        for (Path f : fwd) {
            for (Path w : bwd) {
                List<Track> mid = new ArrayList<>(f.nodes);
                for (int k = w.nodes.size() - 1; k >= 0; k--) mid.add(w.nodes.get(k)); // 出発側 → ゴール側の順
                Set<String> ids = new HashSet<>();
                for (Track t : mid) ids.add(t.id);
                if (ids.size() != mid.size()) continue; // 同じ曲を2回通らない

                List<Track> tracks = new ArrayList<>();
                tracks.add(start);
                tracks.addAll(mid);
                tracks.add(goal);
                double[] dists = new double[tracks.size() - 1];
                for (int k = 0; k < dists.length; k++) dists[k] = tagDistance(tracks.get(k), tracks.get(k + 1));

                Track fl = f.nodes.isEmpty() ? start : f.nodes.get(f.nodes.size() - 1);
                Track wl = w.nodes.isEmpty() ? goal : w.nodes.get(w.nodes.size() - 1);
                double joint = tagDistance(fl, wl); // 出会う一歩
                double cost = f.cost + w.cost + hopCost(joint, 0, 0, h) + 1.0 * std(dists);

                if (best == null || cost < best.cost) {
                    Result r = new Result();
                    r.tracks = tracks;
                    r.dists = dists;
                    r.energy = new double[tracks.size()];
                    r.energyKnown = new boolean[tracks.size()];
                    for (int k = 0; k < tracks.size(); k++) {
                        Energy e = energyOf(tracks.get(k));
                        r.energy[k] = e.value();
                        r.energyKnown[k] = e.known();
                    }
                    r.target = target;
                    r.cost = cost;
                    double mh = dists[0];
                    int gi = 0;
                    for (int k = 1; k < dists.length; k++) if (dists[k] > mh) { mh = dists[k]; gi = k; }
                    r.maxHop = mh;
                    r.gapIndex = gi;
                    best = r;
                }
            }
        }
        return best;
    }
}
