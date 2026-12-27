// glas-hintergrund: Video als Desktop-Hintergrund mit moeglichst wenig Grafikspeicher.
// Decodiert mit Vulkan Video und reicht die Bilder als dmabuf an den Compositor weiter: kein OpenGL, kein CUDA, keine Swapchain.
// Erwartet H.264 (Annex B) aus umwandeln.sh: ein IDR-Bild am Anfang, danach nur P-Bilder mit einem Referenzbild.
// Aufruf: glas-hintergrund video.h264 fps monitore [ton.pcm lautstaerke]
// Das Video ist ein Graubild: oben die Helligkeit (w x h), darunter nebeneinander die Farbkanaele U und V (je w/2 x h/2).
// So reichen drei Kopien in einkanalige Bilder. NVIDIAs EGL kann NV12 nicht als einzelne Ebenen importieren, YUV420 schon.
// SIGUSR1 = Pause, SIGUSR2 = weiter, SIGHUP = auch weiter, wenn der Hintergrund selbst verdeckt ist (das Glas zeigt ihn dann noch)
#define _GNU_SOURCE
#include <vulkan/vulkan.h>
#include <wayland-client.h>
#include <pulse/simple.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/signalfd.h>
#include <sys/stat.h>
#include <sys/timerfd.h>
#include <time.h>
#include <unistd.h>
#include "xdg-shell.h"
#include "linux-dmabuf.h"
#include "viewporter.h"
#include "color-representation.h"

#define DIE(...) do { fprintf(stderr, "glas-hintergrund: " __VA_ARGS__); fputc('\n', stderr); exit(1); } while (0)
#define VK(x) do { VkResult r_ = (x); if (r_ != VK_SUCCESS) DIE("%s: %d", #x, r_); } while (0)
#define YU12 0x32315559
#define OUT 3          // Bilder fuer den Compositor: eins sichtbar, eins unterwegs, eins in Arbeit
#define MAXMON 8
#define MAXSLICE 16

// ---------------------------------------------------------------- H.264 lesen
typedef struct { const uint8_t *d; size_t n, bit; } Bits;
static uint32_t u(Bits *b, int n) { uint32_t v = 0; while (n--) { v = v << 1 | (b->bit / 8 < b->n ? b->d[b->bit / 8] >> (7 - b->bit % 8) & 1 : 0); b->bit++; } return v; }
static uint32_t ue(Bits *b) { int z = 0; while (!u(b, 1) && z < 32) z++; return z ? (1u << z) - 1 + u(b, z) : 0; }
static int32_t se(Bits *b) { uint32_t k = ue(b); return k & 1 ? (int32_t)(k + 1) / 2 : -(int32_t)(k / 2); }
static size_t unescape(uint8_t *o, const uint8_t *s, size_t n) { size_t k = 0; for (size_t i = 0; i < n; i++) { if (i > 1 && s[i] == 3 && !s[i - 1] && !s[i - 2]) continue; o[k++] = s[i]; } return k; }

typedef struct { VkDeviceSize off, size; uint32_t slices, slice[MAXSLICE]; StdVideoDecodeH264PictureInfo pic; } Frame;
static StdVideoH264SequenceParameterSet sps;
static StdVideoH264PictureParameterSet pps;
static bool have_sps, have_pps;
static Frame *frames; static uint32_t nframes;
static uint32_t width, height, coded_w, coded_h;

static void read_sps(Bits *b) {
    static const int levels[] = {10, 11, 12, 13, 20, 21, 22, 30, 31, 32, 40, 41, 42, 50, 51, 52, 60, 61, 62};
    sps.profile_idc = u(b, 8); uint32_t c = u(b, 8); int level = u(b, 8);
    sps.flags.constraint_set0_flag = c >> 7 & 1; sps.flags.constraint_set1_flag = c >> 6 & 1; sps.flags.constraint_set2_flag = c >> 5 & 1;
    sps.flags.constraint_set3_flag = c >> 4 & 1; sps.flags.constraint_set4_flag = c >> 3 & 1; sps.flags.constraint_set5_flag = c >> 2 & 1;
    for (int i = 0; i < 19; i++) if (levels[i] == level) sps.level_idc = i;
    sps.seq_parameter_set_id = ue(b); sps.chroma_format_idc = STD_VIDEO_H264_CHROMA_FORMAT_IDC_420;
    if (sps.profile_idc >= 100) {
        sps.chroma_format_idc = ue(b); sps.bit_depth_luma_minus8 = ue(b); sps.bit_depth_chroma_minus8 = ue(b);
        if (sps.chroma_format_idc != 1 || sps.bit_depth_luma_minus8 || sps.bit_depth_chroma_minus8) DIE("nur 8 Bit 4:2:0");
        sps.flags.qpprime_y_zero_transform_bypass_flag = u(b, 1); if (u(b, 1)) DIE("Skalierungsmatrix nicht unterstuetzt");
    }
    sps.log2_max_frame_num_minus4 = ue(b); sps.pic_order_cnt_type = ue(b);
    if (sps.pic_order_cnt_type == 0) sps.log2_max_pic_order_cnt_lsb_minus4 = ue(b); else if (sps.pic_order_cnt_type == 1) DIE("POC-Typ 1");
    sps.max_num_ref_frames = ue(b); if (sps.max_num_ref_frames > 1) DIE("mehr als ein Referenzbild, bitte mit umwandeln.sh vorbereiten");
    sps.flags.gaps_in_frame_num_value_allowed_flag = u(b, 1);
    sps.pic_width_in_mbs_minus1 = ue(b); sps.pic_height_in_map_units_minus1 = ue(b);
    if (!(sps.flags.frame_mbs_only_flag = u(b, 1))) DIE("Halbbilder nicht unterstuetzt");
    sps.flags.direct_8x8_inference_flag = u(b, 1);
    if ((sps.flags.frame_cropping_flag = u(b, 1))) { sps.frame_crop_left_offset = ue(b); sps.frame_crop_right_offset = ue(b); sps.frame_crop_top_offset = ue(b); sps.frame_crop_bottom_offset = ue(b); }
    coded_w = (sps.pic_width_in_mbs_minus1 + 1) * 16; coded_h = (sps.pic_height_in_map_units_minus1 + 1) * 16;
    width = coded_w - 2 * (sps.frame_crop_left_offset + sps.frame_crop_right_offset); height = coded_h - 2 * (sps.frame_crop_top_offset + sps.frame_crop_bottom_offset);
    if (width % 16 || height % 3) DIE("Video bitte mit umwandeln.sh vorbereiten"); height = height / 3 * 2;
    have_sps = true;
}
static void read_pps(Bits *b) {
    pps.pic_parameter_set_id = ue(b); pps.seq_parameter_set_id = ue(b); pps.flags.entropy_coding_mode_flag = u(b, 1); pps.flags.bottom_field_pic_order_in_frame_present_flag = u(b, 1);
    if (ue(b)) DIE("Slice-Gruppen nicht unterstuetzt");
    pps.num_ref_idx_l0_default_active_minus1 = ue(b); pps.num_ref_idx_l1_default_active_minus1 = ue(b);
    pps.flags.weighted_pred_flag = u(b, 1); pps.weighted_bipred_idc = u(b, 2); pps.pic_init_qp_minus26 = se(b); pps.pic_init_qs_minus26 = se(b); pps.chroma_qp_index_offset = se(b);
    pps.flags.deblocking_filter_control_present_flag = u(b, 1); pps.flags.constrained_intra_pred_flag = u(b, 1); pps.flags.redundant_pic_cnt_present_flag = u(b, 1);
    pps.second_chroma_qp_index_offset = pps.chroma_qp_index_offset;
    size_t end = b->n * 8; while (end && !(b->d[(end - 1) / 8] >> (7 - (end - 1) % 8) & 1)) end--;
    if (b->bit + 1 < end) { pps.flags.transform_8x8_mode_flag = u(b, 1); if (u(b, 1)) DIE("Skalierungsmatrix nicht unterstuetzt"); pps.second_chroma_qp_index_offset = se(b); }
    have_pps = true;
}

// Zerlegt die Datei. out == NULL: nur Groesse bestimmen
static VkDeviceSize parse(const uint8_t *d, size_t n, uint8_t *out, VkDeviceSize align) {
    VkDeviceSize pos = 0; uint32_t f = 0; Frame *cur = NULL; int32_t prev_num = 0, num_off = 0, prev_lsb = 0, prev_msb = 0;
    size_t i = 0; while (i + 3 < n && !(d[i] == 0 && d[i + 1] == 0 && d[i + 2] == 1)) i++;
    while (i + 3 < n) {
        size_t s = i + 3; const uint8_t *next = memmem(d + s, n - s, "\0\0\1", 3); size_t e = next ? (size_t)(next - d) : n; i = e;
        size_t end = e; while (end > s && !d[end - 1]) end--;
        int type = d[s] & 31, ref = d[s] >> 5 & 3; uint8_t head[256];
        size_t hn = unescape(head, d + s + 1, end - s - 1 < 250 ? end - s - 1 : 250); Bits b = {head, hn, 0};
        if (type == 7 && !have_sps) read_sps(&b);
        else if (type == 8 && !have_pps) read_pps(&b);
        else if (type == 1 || type == 5) {
            if (!have_sps || !have_pps) DIE("Bilddaten vor den Parametern");
            uint32_t first = ue(&b), st = ue(&b) % 5; ue(&b);
            if (st != 0 && st != 2) DIE("nur I- und P-Bilder");
            if (first == 0) {
                if (cur) { cur->size = pos - cur->off; pos = (pos + align - 1) / align * align; }
                if (out) { cur = &frames[f]; cur->off = pos; } else { static Frame dummy; memset(&dummy, 0, sizeof dummy); cur = &dummy; cur->off = pos; }
                f++;
                StdVideoDecodeH264PictureInfo *p = &cur->pic; int max = 1 << (sps.log2_max_frame_num_minus4 + 4);
                p->frame_num = u(&b, sps.log2_max_frame_num_minus4 + 4); p->flags.IdrPicFlag = type == 5; p->flags.is_intra = st == 2; p->flags.is_reference = ref != 0;
                p->seq_parameter_set_id = sps.seq_parameter_set_id; p->pic_parameter_set_id = pps.pic_parameter_set_id;
                if (type == 5) { p->idr_pic_id = ue(&b); num_off = prev_num = prev_lsb = prev_msb = 0; }
                if (f == 1 && type != 5) DIE("erstes Bild ist kein IDR");
                int poc;
                if (sps.pic_order_cnt_type == 0) {
                    int bits = sps.log2_max_pic_order_cnt_lsb_minus4 + 4, lsb = u(&b, bits), m = 1 << bits, msb = prev_msb;
                    if (lsb < prev_lsb && prev_lsb - lsb >= m / 2) msb += m; else if (lsb > prev_lsb && lsb - prev_lsb > m / 2) msb -= m;
                    if (ref) { prev_lsb = lsb; prev_msb = msb; } poc = msb + lsb;
                } else { if (prev_num > p->frame_num) num_off += max; poc = 2 * (num_off + p->frame_num) - !ref; }
                prev_num = p->frame_num; p->PicOrderCnt[0] = p->PicOrderCnt[1] = poc;
            }
            if (!cur || cur->slices == MAXSLICE) DIE("zu viele Slices");
            cur->slice[cur->slices++] = pos - cur->off;
            if (out) { memcpy(out + pos, "\0\0\1", 3); memcpy(out + pos + 3, d + s, end - s); }
            pos += 3 + end - s;
        }
    }
    if (cur) cur->size = pos - cur->off;
    nframes = f; return (pos + align - 1) / align * align + align;
}

// ---------------------------------------------------------------- Vulkan
static VkPhysicalDevice phys; static VkDevice dev; static VkQueue queue; static uint32_t family;
static VkVideoSessionKHR session; static VkVideoSessionParametersKHR params; static VkCommandPool pool;
static VkBuffer stream; static VkImage dpb[2]; static VkImageView dpb_view[2];
static VkDeviceSize size_align;
static struct Out { VkImage img[3]; VkDeviceMemory mem[3]; VkCommandBuffer cmd; VkFence fence; struct wl_buffer *wl; int busy; } out[OUT];
#define FN(n) static PFN_##n n##_
FN(vkCreateVideoSessionKHR); FN(vkGetVideoSessionMemoryRequirementsKHR); FN(vkBindVideoSessionMemoryKHR); FN(vkCreateVideoSessionParametersKHR);
FN(vkCmdBeginVideoCodingKHR); FN(vkCmdControlVideoCodingKHR); FN(vkCmdDecodeVideoKHR); FN(vkCmdEndVideoCodingKHR); FN(vkGetMemoryFdKHR); FN(vkGetImageDrmFormatModifierPropertiesEXT);

static VkVideoDecodeH264ProfileInfoKHR h264 = {VK_STRUCTURE_TYPE_VIDEO_DECODE_H264_PROFILE_INFO_KHR, .pictureLayout = VK_VIDEO_DECODE_H264_PICTURE_LAYOUT_PROGRESSIVE_KHR};
static VkVideoProfileInfoKHR profile = {VK_STRUCTURE_TYPE_VIDEO_PROFILE_INFO_KHR, &h264, VK_VIDEO_CODEC_OPERATION_DECODE_H264_BIT_KHR, VK_VIDEO_CHROMA_SUBSAMPLING_420_BIT_KHR, VK_VIDEO_COMPONENT_BIT_DEPTH_8_BIT_KHR, VK_VIDEO_COMPONENT_BIT_DEPTH_8_BIT_KHR};
static VkVideoProfileListInfoKHR profiles = {VK_STRUCTURE_TYPE_VIDEO_PROFILE_LIST_INFO_KHR, NULL, 1, &profile};

static VkDeviceMemory allocate(VkMemoryRequirements r, VkMemoryPropertyFlags want, VkMemoryPropertyFlags avoid, const void *next) {
    VkPhysicalDeviceMemoryProperties m; vkGetPhysicalDeviceMemoryProperties(phys, &m); VkDeviceMemory mem;
    for (int pass = 0; pass < 3; pass++) for (uint32_t i = 0; i < m.memoryTypeCount; i++) {
        VkMemoryPropertyFlags f = m.memoryTypes[i].propertyFlags;
        if (!(r.memoryTypeBits >> i & 1) || (pass < 2 && (f & want) != want) || (pass < 1 && f & avoid)) continue;
        VkMemoryAllocateInfo a = {VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO, next, r.size, i};
        if (vkAllocateMemory(dev, &a, NULL, &mem) == VK_SUCCESS) return mem;
    }
    DIE("kein passender Speicher");
}

static void vulkan_init(void) {
    VkApplicationInfo ai = {VK_STRUCTURE_TYPE_APPLICATION_INFO, .pApplicationName = "glas-hintergrund", .apiVersion = VK_API_VERSION_1_3};
    VkInstanceCreateInfo ic = {VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO, .pApplicationInfo = &ai}; VkInstance inst; VK(vkCreateInstance(&ic, NULL, &inst));
    PFN_vkGetPhysicalDeviceVideoCapabilitiesKHR getcaps = (void *)vkGetInstanceProcAddr(inst, "vkGetPhysicalDeviceVideoCapabilitiesKHR");
    VkPhysicalDevice all[8]; uint32_t n = 8; vkEnumeratePhysicalDevices(inst, &n, all); h264.stdProfileIdc = sps.profile_idc;
    VkVideoDecodeH264CapabilitiesKHR hc = {VK_STRUCTURE_TYPE_VIDEO_DECODE_H264_CAPABILITIES_KHR}; VkVideoDecodeCapabilitiesKHR dc = {VK_STRUCTURE_TYPE_VIDEO_DECODE_CAPABILITIES_KHR, &hc}; VkVideoCapabilitiesKHR vc = {VK_STRUCTURE_TYPE_VIDEO_CAPABILITIES_KHR, &dc};
    for (uint32_t i = 0; i < n && !phys; i++) {
        VkQueueFamilyProperties q[16]; uint32_t qn = 16; vkGetPhysicalDeviceQueueFamilyProperties(all[i], &qn, q);
        for (uint32_t k = 0; k < qn; k++) if (q[k].queueFlags & VK_QUEUE_VIDEO_DECODE_BIT_KHR && q[k].queueFlags & VK_QUEUE_TRANSFER_BIT && getcaps && getcaps(all[i], &profile, &vc) == VK_SUCCESS && dc.flags & VK_VIDEO_DECODE_CAPABILITY_DPB_AND_OUTPUT_COINCIDE_BIT_KHR) { phys = all[i]; family = k; break; }
    }
    if (!phys) DIE("keine Grafikkarte mit passender Vulkan-Video-Decodierung");
    size_align = vc.minBitstreamBufferSizeAlignment > vc.minBitstreamBufferOffsetAlignment ? vc.minBitstreamBufferSizeAlignment : vc.minBitstreamBufferOffsetAlignment;
    const char *ext[] = {"VK_KHR_video_queue", "VK_KHR_video_decode_queue", "VK_KHR_video_decode_h264", "VK_KHR_external_memory_fd", "VK_EXT_external_memory_dma_buf", "VK_EXT_image_drm_format_modifier"};
    float prio = 0; VkDeviceQueueCreateInfo qc = {VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO, .queueFamilyIndex = family, .queueCount = 1, .pQueuePriorities = &prio};
    VkPhysicalDeviceVulkan13Features f13 = {VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_VULKAN_1_3_FEATURES, .synchronization2 = VK_TRUE};
    VkDeviceCreateInfo d = {VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO, &f13, .queueCreateInfoCount = 1, .pQueueCreateInfos = &qc, .enabledExtensionCount = 6, .ppEnabledExtensionNames = ext};
    VK(vkCreateDevice(phys, &d, NULL, &dev)); vkGetDeviceQueue(dev, family, 0, &queue);
#define GET(n) n##_ = (void *)vkGetDeviceProcAddr(dev, #n)
    GET(vkCreateVideoSessionKHR); GET(vkGetVideoSessionMemoryRequirementsKHR); GET(vkBindVideoSessionMemoryKHR); GET(vkCreateVideoSessionParametersKHR);
    GET(vkCmdBeginVideoCodingKHR); GET(vkCmdControlVideoCodingKHR); GET(vkCmdDecodeVideoKHR); GET(vkCmdEndVideoCodingKHR); GET(vkGetMemoryFdKHR); GET(vkGetImageDrmFormatModifierPropertiesEXT);

    VkVideoSessionCreateInfoKHR sc = {VK_STRUCTURE_TYPE_VIDEO_SESSION_CREATE_INFO_KHR, .queueFamilyIndex = family, .pVideoProfile = &profile, .pictureFormat = VK_FORMAT_G8_B8R8_2PLANE_420_UNORM,
        .maxCodedExtent = {coded_w, coded_h}, .referencePictureFormat = VK_FORMAT_G8_B8R8_2PLANE_420_UNORM, .maxDpbSlots = 2, .maxActiveReferencePictures = 1, .pStdHeaderVersion = &vc.stdHeaderVersion};
    VK(vkCreateVideoSessionKHR_(dev, &sc, NULL, &session));
    VkVideoSessionMemoryRequirementsKHR mr[16]; uint32_t mn = 16; for (int i = 0; i < 16; i++) mr[i] = (VkVideoSessionMemoryRequirementsKHR){VK_STRUCTURE_TYPE_VIDEO_SESSION_MEMORY_REQUIREMENTS_KHR};
    vkGetVideoSessionMemoryRequirementsKHR_(dev, session, &mn, mr); VkBindVideoSessionMemoryInfoKHR bi[16]; VkDeviceSize sum = 0;
    for (uint32_t i = 0; i < mn; i++) { bi[i] = (VkBindVideoSessionMemoryInfoKHR){VK_STRUCTURE_TYPE_BIND_VIDEO_SESSION_MEMORY_INFO_KHR, .memoryBindIndex = mr[i].memoryBindIndex, .memory = allocate(mr[i].memoryRequirements, 0, 0, NULL), .memorySize = mr[i].memoryRequirements.size}; sum += bi[i].memorySize; }
    VK(vkBindVideoSessionMemoryKHR_(dev, session, mn, bi)); fprintf(stderr, "Sitzung %.1f MB\n", sum / 1048576.0);
    VkVideoDecodeH264SessionParametersAddInfoKHR add = {VK_STRUCTURE_TYPE_VIDEO_DECODE_H264_SESSION_PARAMETERS_ADD_INFO_KHR, NULL, 1, &sps, 1, &pps};
    VkVideoDecodeH264SessionParametersCreateInfoKHR hp = {VK_STRUCTURE_TYPE_VIDEO_DECODE_H264_SESSION_PARAMETERS_CREATE_INFO_KHR, NULL, 1, 1, &add};
    VkVideoSessionParametersCreateInfoKHR pc = {VK_STRUCTURE_TYPE_VIDEO_SESSION_PARAMETERS_CREATE_INFO_KHR, &hp, .videoSession = session}; VK(vkCreateVideoSessionParametersKHR_(dev, &pc, NULL, &params));

    VkImageCreateInfo im = {VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO, &profiles, 0, VK_IMAGE_TYPE_2D, VK_FORMAT_G8_B8R8_2PLANE_420_UNORM, {coded_w, coded_h, 1}, 1, 1, VK_SAMPLE_COUNT_1_BIT, VK_IMAGE_TILING_OPTIMAL,
        VK_IMAGE_USAGE_VIDEO_DECODE_DST_BIT_KHR | VK_IMAGE_USAGE_VIDEO_DECODE_DPB_BIT_KHR | VK_IMAGE_USAGE_TRANSFER_SRC_BIT};
    for (int i = 0; i < 2; i++) {
        VK(vkCreateImage(dev, &im, NULL, &dpb[i])); VkMemoryRequirements r; vkGetImageMemoryRequirements(dev, dpb[i], &r); VK(vkBindImageMemory(dev, dpb[i], allocate(r, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, 0, NULL), 0));
        VkImageViewUsageCreateInfo vu = {VK_STRUCTURE_TYPE_IMAGE_VIEW_USAGE_CREATE_INFO, NULL, VK_IMAGE_USAGE_VIDEO_DECODE_DST_BIT_KHR | VK_IMAGE_USAGE_VIDEO_DECODE_DPB_BIT_KHR};
        VkImageViewCreateInfo vi = {VK_STRUCTURE_TYPE_IMAGE_VIEW_CREATE_INFO, &vu, 0, dpb[i], VK_IMAGE_VIEW_TYPE_2D, im.format, .subresourceRange = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, 1}}; VK(vkCreateImageView(dev, &vi, NULL, &dpb_view[i]));
    }
    VkCommandPoolCreateInfo cp = {VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO, NULL, VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT, family}; VK(vkCreateCommandPool(dev, &cp, NULL, &pool));
}

// Alle Bilddaten liegen einmal im normalen Arbeitsspeicher, die Karte liest sie dort selbst
static void load(const char *path) {
    int fd = open(path, O_RDONLY | O_CLOEXEC); struct stat st; if (fd < 0 || fstat(fd, &st)) DIE("%s: %s", path, strerror(errno));
    uint8_t *d = mmap(NULL, st.st_size, PROT_READ, MAP_PRIVATE, fd, 0); if (d == MAP_FAILED) DIE("mmap"); close(fd);
    parse(d, st.st_size, NULL, 1); if (!nframes) DIE("keine Bilder gefunden"); vulkan_init();
    VkDeviceSize size = parse(d, st.st_size, NULL, size_align); frames = calloc(nframes, sizeof *frames);
    VkBufferCreateInfo bc = {VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO, &profiles, 0, size, VK_BUFFER_USAGE_VIDEO_DECODE_SRC_BIT_KHR}; VK(vkCreateBuffer(dev, &bc, NULL, &stream));
    VkMemoryRequirements r; vkGetBufferMemoryRequirements(dev, stream, &r);
    VkDeviceMemory m = allocate(r, VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, NULL); void *p; VK(vkBindBufferMemory(dev, stream, m, 0)); VK(vkMapMemory(dev, m, 0, VK_WHOLE_SIZE, 0, &p));
    parse(d, st.st_size, p, size_align); vkUnmapMemory(dev, m); munmap(d, st.st_size);
}

static void barrier(VkCommandBuffer c, VkImage i, VkImageLayout from, VkImageLayout to, VkPipelineStageFlags2 s1, VkAccessFlags2 a1, VkPipelineStageFlags2 s2, VkAccessFlags2 a2) {
    VkImageMemoryBarrier2 b = {VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER_2, NULL, s1, a1, s2, a2, from, to, VK_QUEUE_FAMILY_IGNORED, VK_QUEUE_FAMILY_IGNORED, i, {VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, 1}};
    VkDependencyInfo d = {VK_STRUCTURE_TYPE_DEPENDENCY_INFO, .imageMemoryBarrierCount = 1, .pImageMemoryBarriers = &b}; vkCmdPipelineBarrier2(c, &d);
}

static uint32_t pos; static int refslot = -1; static uint32_t refframe; static bool started;
static void decode(struct Out *o) {
    Frame *f = &frames[pos]; int cur = refslot == 0; VkCommandBuffer c = o->cmd; if (f->pic.flags.IdrPicFlag) refslot = -1;
    VK(vkResetFences(dev, 1, &o->fence)); VkCommandBufferBeginInfo bi = {VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO, NULL, VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT}; VK(vkBeginCommandBuffer(c, &bi));
#define DEC VK_PIPELINE_STAGE_2_VIDEO_DECODE_BIT_KHR
#define CPY VK_PIPELINE_STAGE_2_COPY_BIT
    barrier(c, dpb[cur], VK_IMAGE_LAYOUT_UNDEFINED, VK_IMAGE_LAYOUT_VIDEO_DECODE_DPB_KHR, DEC | CPY, 0, DEC, VK_ACCESS_2_VIDEO_DECODE_WRITE_BIT_KHR);
    VkVideoPictureResourceInfoKHR pr[2]; StdVideoDecodeH264ReferenceInfo si[2] = {0}; VkVideoDecodeH264DpbSlotInfoKHR ds[2]; VkVideoReferenceSlotInfoKHR rs[2]; uint32_t n = 0;
    if (refslot >= 0) { si[n].FrameNum = frames[refframe].pic.frame_num; memcpy(si[n].PicOrderCnt, frames[refframe].pic.PicOrderCnt, sizeof si[n].PicOrderCnt); n++; }
    si[n].FrameNum = f->pic.frame_num; memcpy(si[n].PicOrderCnt, f->pic.PicOrderCnt, sizeof si[n].PicOrderCnt); n++;
    for (uint32_t i = 0; i < n; i++) {
        int slot = i == n - 1 ? cur : refslot;
        pr[i] = (VkVideoPictureResourceInfoKHR){VK_STRUCTURE_TYPE_VIDEO_PICTURE_RESOURCE_INFO_KHR, NULL, {0, 0}, {coded_w, coded_h}, 0, dpb_view[slot]};
        ds[i] = (VkVideoDecodeH264DpbSlotInfoKHR){VK_STRUCTURE_TYPE_VIDEO_DECODE_H264_DPB_SLOT_INFO_KHR, NULL, &si[i]};
        rs[i] = (VkVideoReferenceSlotInfoKHR){VK_STRUCTURE_TYPE_VIDEO_REFERENCE_SLOT_INFO_KHR, &ds[i], slot, &pr[i]};
    }
    VkVideoReferenceSlotInfoKHR begin[2]; memcpy(begin, rs, sizeof begin); begin[n - 1].slotIndex = -1;
    VkVideoBeginCodingInfoKHR vb = {VK_STRUCTURE_TYPE_VIDEO_BEGIN_CODING_INFO_KHR, .videoSession = session, .videoSessionParameters = params, .referenceSlotCount = n, .pReferenceSlots = begin}; vkCmdBeginVideoCodingKHR_(c, &vb);
    if (!started) { VkVideoCodingControlInfoKHR ci = {VK_STRUCTURE_TYPE_VIDEO_CODING_CONTROL_INFO_KHR, NULL, VK_VIDEO_CODING_CONTROL_RESET_BIT_KHR}; vkCmdControlVideoCodingKHR_(c, &ci); started = true; }
    VkVideoDecodeH264PictureInfoKHR hp = {VK_STRUCTURE_TYPE_VIDEO_DECODE_H264_PICTURE_INFO_KHR, NULL, &f->pic, f->slices, f->slice};
    VkVideoDecodeInfoKHR di = {VK_STRUCTURE_TYPE_VIDEO_DECODE_INFO_KHR, &hp, 0, stream, f->off, (f->size + size_align - 1) / size_align * size_align, pr[n - 1], &rs[n - 1], n - 1, rs}; vkCmdDecodeVideoKHR_(c, &di);
    VkVideoEndCodingInfoKHR ve = {VK_STRUCTURE_TYPE_VIDEO_END_CODING_INFO_KHR}; vkCmdEndVideoCodingKHR_(c, &ve);

    barrier(c, dpb[cur], VK_IMAGE_LAYOUT_VIDEO_DECODE_DPB_KHR, VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL, DEC, VK_ACCESS_2_VIDEO_DECODE_WRITE_BIT_KHR, CPY, VK_ACCESS_2_TRANSFER_READ_BIT);
    for (int k = 0; k < 3; k++) barrier(c, o->img[k], VK_IMAGE_LAYOUT_UNDEFINED, VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, CPY, 0, CPY, VK_ACCESS_2_TRANSFER_WRITE_BIT);
    for (int k = 0; k < 3; k++) {
        VkImageCopy cp = {{VK_IMAGE_ASPECT_PLANE_0_BIT, 0, 0, 1}, {k == 2 ? width / 2 : 0, k ? height : 0, 0}, {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1}, {0}, {k ? width / 2 : width, k ? height / 2 : height, 1}};
        vkCmdCopyImage(c, dpb[cur], VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL, o->img[k], VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, 1, &cp);
    }
    barrier(c, dpb[cur], VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL, VK_IMAGE_LAYOUT_VIDEO_DECODE_DPB_KHR, CPY, 0, DEC, VK_ACCESS_2_VIDEO_DECODE_READ_BIT_KHR);
    for (int k = 0; k < 3; k++) barrier(c, o->img[k], VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL, VK_IMAGE_LAYOUT_GENERAL, CPY, VK_ACCESS_2_TRANSFER_WRITE_BIT, VK_PIPELINE_STAGE_2_NONE, 0);
    VK(vkEndCommandBuffer(c)); VkSubmitInfo s = {VK_STRUCTURE_TYPE_SUBMIT_INFO, .commandBufferCount = 1, .pCommandBuffers = &c}; VK(vkQueueSubmit(queue, 1, &s, o->fence));
    if (f->pic.flags.is_reference) { refslot = cur; refframe = pos; }
    pos = (pos + 1) % nframes;
}

// ---------------------------------------------------------------- Wayland
static struct wl_display *dpy; static struct wl_compositor *comp; static struct xdg_wm_base *wm; static struct zwp_linux_dmabuf_v1 *dmabuf; static struct wp_viewporter *viewporter; static struct wp_color_representation_manager_v1 *colors;
static uint64_t mods[64]; static int nmods;
static struct Mon { struct wl_surface *s; struct xdg_surface *x; struct xdg_toplevel *t; struct wp_viewport *v; int w, h; bool ready; } mon[MAXMON]; static int nmon = 1;
static bool visible = true, waiting, paused, force; static int tfd; static struct Out *ready;

static void arm(bool on, double fps) { static double f; if (fps) f = fps; long ns = 1e9 / f; struct itimerspec t = {{0, ns}, {0, 1}}; if (!on) memset(&t, 0, sizeof t); timerfd_settime(tfd, 0, &t, NULL); }
static void on_mod(void *d, struct zwp_linux_dmabuf_v1 *m, uint32_t f, uint32_t hi, uint32_t lo) { (void)d; (void)m; if (f == YU12 && nmods < 64) mods[nmods++] = (uint64_t)hi << 32 | lo; }
static void on_fmt(void *d, struct zwp_linux_dmabuf_v1 *m, uint32_t f) { (void)d; (void)m; (void)f; }
static const struct zwp_linux_dmabuf_v1_listener dmabuf_l = {on_fmt, on_mod};
static void on_ping(void *d, struct xdg_wm_base *w, uint32_t s) { (void)d; xdg_wm_base_pong(w, s); }
static const struct xdg_wm_base_listener wm_l = {on_ping};
static void on_global(void *d, struct wl_registry *r, uint32_t id, const char *i, uint32_t v) {
    (void)d; (void)v;
    if (!strcmp(i, wl_compositor_interface.name)) comp = wl_registry_bind(r, id, &wl_compositor_interface, 4);
    else if (!strcmp(i, xdg_wm_base_interface.name)) { wm = wl_registry_bind(r, id, &xdg_wm_base_interface, 1); xdg_wm_base_add_listener(wm, &wm_l, NULL); }
    else if (!strcmp(i, zwp_linux_dmabuf_v1_interface.name)) { dmabuf = wl_registry_bind(r, id, &zwp_linux_dmabuf_v1_interface, 3); zwp_linux_dmabuf_v1_add_listener(dmabuf, &dmabuf_l, NULL); }
    else if (!strcmp(i, wp_viewporter_interface.name)) viewporter = wl_registry_bind(r, id, &wp_viewporter_interface, 1);
    else if (!strcmp(i, wp_color_representation_manager_v1_interface.name)) colors = wl_registry_bind(r, id, &wp_color_representation_manager_v1_interface, 1);
}
static void on_gone(void *d, struct wl_registry *r, uint32_t id) { (void)d; (void)r; (void)id; }
static const struct wl_registry_listener reg_l = {on_global, on_gone};
static void on_release(void *d, struct wl_buffer *b) { (void)b; struct Out *o = d; o->busy = 0; }
static const struct wl_buffer_listener buf_l = {on_release};
static void on_frame(void *d, struct wl_callback *c, uint32_t t) { (void)d; (void)t; wl_callback_destroy(c); visible = true; if (waiting && !paused) { waiting = false; arm(true, 0); } }
static const struct wl_callback_listener frame_l = {on_frame};

static void show(struct Mon *m, struct Out *o) {
    if (m->w && m->h) {   // Monitor fuellen, Seitenverhaeltnis behalten
        double k = (double)width / m->w < (double)height / m->h ? (double)width / m->w : (double)height / m->h, sw = m->w * k, sh = m->h * k;
        wp_viewport_set_source(m->v, wl_fixed_from_double((width - sw) / 2), wl_fixed_from_double((height - sh) / 2), wl_fixed_from_double(sw), wl_fixed_from_double(sh)); wp_viewport_set_destination(m->v, m->w, m->h);
    }
    struct wl_callback *cb = wl_surface_frame(m->s); wl_callback_add_listener(cb, &frame_l, NULL);
    wl_surface_attach(m->s, o->wl, 0, 0); wl_surface_damage_buffer(m->s, 0, 0, INT32_MAX, INT32_MAX); wl_surface_commit(m->s); o->busy = 1;
}
static struct Out *last;
static void on_conf(void *d, struct xdg_surface *x, uint32_t s) { struct Mon *m = d; xdg_surface_ack_configure(x, s); m->ready = true; if (last) show(m, last); }
static const struct xdg_surface_listener surf_l = {on_conf};
static void on_size(void *d, struct xdg_toplevel *t, int32_t w, int32_t h, struct wl_array *st) { (void)t; (void)st; struct Mon *m = d; if (w > 0 && h > 0) { m->w = w; m->h = h; } }
static void on_close(void *d, struct xdg_toplevel *t) { (void)d; (void)t; exit(0); }
static const struct xdg_toplevel_listener top_l = {.configure = on_size, .close = on_close};

static bool supported(VkFormat fmt, uint64_t mod) {
    VkDrmFormatModifierPropertiesListEXT ml = {VK_STRUCTURE_TYPE_DRM_FORMAT_MODIFIER_PROPERTIES_LIST_EXT}; VkFormatProperties2 fp = {VK_STRUCTURE_TYPE_FORMAT_PROPERTIES_2, &ml}; VkDrmFormatModifierPropertiesEXT mp[64];
    vkGetPhysicalDeviceFormatProperties2(phys, fmt, &fp); if (ml.drmFormatModifierCount > 64) ml.drmFormatModifierCount = 64; ml.pDrmFormatModifierProperties = mp; vkGetPhysicalDeviceFormatProperties2(phys, fmt, &fp);
    for (uint32_t i = 0; i < ml.drmFormatModifierCount; i++) if (mp[i].drmFormatModifier == mod && mp[i].drmFormatModifierPlaneCount == 1 && mp[i].drmFormatModifierTilingFeatures & VK_FORMAT_FEATURE_TRANSFER_DST_BIT) return true;
    return false;
}
static void outputs_init(void) {
    uint64_t use = 0; bool found = false; VkDeviceSize sum = 0;
    for (int k = 0; k < nmods; k++) if (mods[k] >= use && supported(VK_FORMAT_R8_UNORM, mods[k])) { use = mods[k]; found = true; }
    if (getenv("GLAS_MOD")) use = strtoull(getenv("GLAS_MOD"), NULL, 16);
    if (!found) DIE("Compositor und Grafikkarte haben kein gemeinsames Format (%d angeboten)", nmods);
    for (int i = 0; i < OUT; i++) {
        struct Out *o = &out[i]; struct zwp_linux_buffer_params_v1 *p = zwp_linux_dmabuf_v1_create_params(dmabuf); int fd[3];
        for (int k = 0; k < 3; k++) {
            VkImageDrmFormatModifierListCreateInfoEXT lc = {VK_STRUCTURE_TYPE_IMAGE_DRM_FORMAT_MODIFIER_LIST_CREATE_INFO_EXT, NULL, 1, &use}; VkExternalMemoryImageCreateInfo ec = {VK_STRUCTURE_TYPE_EXTERNAL_MEMORY_IMAGE_CREATE_INFO, &lc, VK_EXTERNAL_MEMORY_HANDLE_TYPE_DMA_BUF_BIT_EXT};
            VkImageCreateInfo im = {VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO, &ec, 0, VK_IMAGE_TYPE_2D, VK_FORMAT_R8_UNORM, {k ? width / 2 : width, k ? height / 2 : height, 1}, 1, 1, VK_SAMPLE_COUNT_1_BIT, VK_IMAGE_TILING_DRM_FORMAT_MODIFIER_EXT, VK_IMAGE_USAGE_TRANSFER_DST_BIT};
            VK(vkCreateImage(dev, &im, NULL, &o->img[k])); VkMemoryRequirements r; vkGetImageMemoryRequirements(dev, o->img[k], &r); sum += r.size;
            VkMemoryDedicatedAllocateInfo da = {VK_STRUCTURE_TYPE_MEMORY_DEDICATED_ALLOCATE_INFO, NULL, o->img[k]}; VkExportMemoryAllocateInfo ea = {VK_STRUCTURE_TYPE_EXPORT_MEMORY_ALLOCATE_INFO, &da, VK_EXTERNAL_MEMORY_HANDLE_TYPE_DMA_BUF_BIT_EXT};
            o->mem[k] = allocate(r, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, 0, &ea); VK(vkBindImageMemory(dev, o->img[k], o->mem[k], 0));
            VkMemoryGetFdInfoKHR gf = {VK_STRUCTURE_TYPE_MEMORY_GET_FD_INFO_KHR, NULL, o->mem[k], VK_EXTERNAL_MEMORY_HANDLE_TYPE_DMA_BUF_BIT_EXT}; VK(vkGetMemoryFdKHR_(dev, &gf, &fd[k]));
            VkImageSubresource sr = {VK_IMAGE_ASPECT_MEMORY_PLANE_0_BIT_EXT, 0, 0}; VkSubresourceLayout l; vkGetImageSubresourceLayout(dev, o->img[k], &sr, &l);
            zwp_linux_buffer_params_v1_add(p, fd[k], k, l.offset, l.rowPitch, use >> 32, use & 0xffffffff);
        }
        o->wl = zwp_linux_buffer_params_v1_create_immed(p, width, height, YU12, 0); zwp_linux_buffer_params_v1_destroy(p); wl_buffer_add_listener(o->wl, &buf_l, o); wl_display_flush(dpy); for (int k = 0; k < 3; k++) close(fd[k]);
        VkCommandBufferAllocateInfo ca = {VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO, NULL, pool, VK_COMMAND_BUFFER_LEVEL_PRIMARY, 1}; VK(vkAllocateCommandBuffers(dev, &ca, &o->cmd)); VkFenceCreateInfo fc = {VK_STRUCTURE_TYPE_FENCE_CREATE_INFO, NULL, VK_FENCE_CREATE_SIGNALED_BIT}; VK(vkCreateFence(dev, &fc, NULL, &o->fence));
    }
    fprintf(stderr, "Bild %ux%u, %u Bilder, Puffer zusammen %.1f MB, Modifier %lx\n", width, height, nframes, sum / 1048576.0, (unsigned long)use);
}

static void prepare(void) {   // naechstes Bild im Voraus decodieren
    if (ready) return;
    for (int i = 0; i < OUT; i++) if (!out[i].busy && &out[i] != last) { decode(ready = &out[i]); return; }
}
static int stat_on; static uint32_t shown, skipped;
static void tick(void) {
    static time_t sec; if (stat_on && time(NULL) != sec) { sec = time(NULL); fprintf(stderr, "Bilder/s %u, ausgelassen %u\n", shown, skipped); shown = skipped = 0; }
    if (!visible && !force) { waiting = true; arm(false, 0); return; }   // niemand sieht den Hintergrund: schlafen, bis GNOME wieder ein Bild will
    prepare(); if (!ready) { skipped++; return; }
    shown++;
    VK(vkWaitForFences(dev, 1, &ready->fence, VK_TRUE, 1000000000)); struct Out *o = ready; ready = NULL; last = o; visible = false;
    for (int i = 0; i < nmon; i++) if (mon[i].ready) show(&mon[i], o);
    prepare();
}

// ---------------------------------------------------------------- Ton
static atomic_bool quiet; static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER; static pthread_cond_t wake = PTHREAD_COND_INITIALIZER; static double volume; static const char *sound;
static void *play(void *a) {
    (void)a; int fd = open(sound, O_RDONLY | O_CLOEXEC); struct stat st; if (fd < 0 || fstat(fd, &st) || st.st_size < 4096) return NULL;
    const int16_t *d = mmap(NULL, st.st_size, PROT_READ, MAP_PRIVATE, fd, 0); close(fd); if (d == MAP_FAILED) return NULL;
    size_t n = st.st_size / 4 * 2, at = 0; pa_sample_spec ss = {PA_SAMPLE_S16LE, 48000, 2}; pa_buffer_attr ba = {(uint32_t)-1, 48000, (uint32_t)-1, (uint32_t)-1, (uint32_t)-1}; pa_simple *s = NULL; int16_t b[9600];
    for (;;) {
        if (quiet) { if (s) { pa_simple_flush(s, NULL); pa_simple_free(s); s = NULL; } pthread_mutex_lock(&lock); while (quiet) pthread_cond_wait(&wake, &lock); pthread_mutex_unlock(&lock); }
        if (!s && !(s = pa_simple_new(NULL, "Glas Hintergrund", PA_STREAM_PLAYBACK, NULL, "Hintergrund", &ss, NULL, &ba, NULL))) { sleep(5); continue; }
        for (int i = 0; i < 9600; i++) { b[i] = d[at] * volume; at = (at + 1) % n; }
        if (pa_simple_write(s, b, sizeof b, NULL) < 0) { pa_simple_free(s); s = NULL; sleep(1); }
    }
}

int main(int argc, char **argv) {
    if (argc < 4) DIE("Aufruf: glas-hintergrund video.h264 fps monitore [ton.pcm lautstaerke]");
    prctl(PR_SET_PDEATHSIG, SIGTERM); double fps = atof(argv[2]); nmon = atoi(argv[3]); if (nmon < 1 || nmon > MAXMON || fps < 1 || fps > 240) DIE("ungueltige Werte");
    sigset_t ss; sigemptyset(&ss); sigaddset(&ss, SIGUSR1); sigaddset(&ss, SIGUSR2); sigaddset(&ss, SIGHUP); sigprocmask(SIG_BLOCK, &ss, NULL); int sfd = signalfd(-1, &ss, SFD_CLOEXEC | SFD_NONBLOCK);
    if (!(dpy = wl_display_connect(NULL))) DIE("kein Wayland"); struct wl_registry *r = wl_display_get_registry(dpy); wl_registry_add_listener(r, &reg_l, NULL); wl_display_roundtrip(dpy); wl_display_roundtrip(dpy);
    if (!comp || !wm || !dmabuf || !viewporter) DIE("Compositor zu alt");
    load(argv[1]); outputs_init(); tfd = timerfd_create(CLOCK_MONOTONIC, TFD_CLOEXEC | TFD_NONBLOCK);
    struct wl_region *none = wl_compositor_create_region(comp), *full = wl_compositor_create_region(comp); wl_region_add(full, 0, 0, INT32_MAX, INT32_MAX);
    for (int i = 0; i < nmon; i++) {
        struct Mon *m = &mon[i]; char t[32]; snprintf(t, sizeof t, "Hintergrund %d", i); m->s = wl_compositor_create_surface(comp); m->v = wp_viewporter_get_viewport(viewporter, m->s);
        if (colors) { struct wp_color_representation_surface_v1 *c = wp_color_representation_manager_v1_get_surface(colors, m->s); wp_color_representation_surface_v1_set_coefficients_and_range(c, WP_COLOR_REPRESENTATION_SURFACE_V1_COEFFICIENTS_BT709, WP_COLOR_REPRESENTATION_SURFACE_V1_RANGE_LIMITED); }
        wl_surface_set_input_region(m->s, none); wl_surface_set_opaque_region(m->s, full);   // Klicks gehen an den Desktop
        m->x = xdg_wm_base_get_xdg_surface(wm, m->s); xdg_surface_add_listener(m->x, &surf_l, m); m->t = xdg_surface_get_toplevel(m->x); xdg_toplevel_add_listener(m->t, &top_l, m); xdg_toplevel_set_title(m->t, t); xdg_toplevel_set_app_id(m->t, "glas-hintergrund"); wl_surface_commit(m->s);
    }
    if (argc > 5 && (volume = atof(argv[5])) > 0) { sound = argv[4]; pthread_t p; pthread_attr_t a; pthread_attr_init(&a); pthread_attr_setstacksize(&a, 256 * 1024); pthread_create(&p, &a, play, NULL); }
    stat_on = getenv("GLAS_STAT") != NULL; arm(true, fps);
    struct pollfd pf[3] = {{wl_display_get_fd(dpy), POLLIN, 0}, {tfd, POLLIN, 0}, {sfd, POLLIN, 0}};
    for (;;) {
        while (wl_display_prepare_read(dpy)) wl_display_dispatch_pending(dpy);
        wl_display_flush(dpy); if (poll(pf, 3, -1) < 0 && errno != EINTR) DIE("poll");
        if (pf[0].revents & POLLIN) wl_display_read_events(dpy); else wl_display_cancel_read(dpy);
        if (pf[0].revents & (POLLHUP | POLLERR) || wl_display_dispatch_pending(dpy) < 0) DIE("Verbindung beendet (%d)", wl_display_get_error(dpy));
        uint64_t x; if (pf[1].revents && read(tfd, &x, 8) == 8 && !paused) tick();
        struct signalfd_siginfo si; while (read(sfd, &si, sizeof si) == sizeof si) {
            paused = si.ssi_signo == SIGUSR1; force = si.ssi_signo == SIGHUP; waiting = false; arm(!paused, 0);
            pthread_mutex_lock(&lock); quiet = paused; pthread_cond_broadcast(&wake); pthread_mutex_unlock(&lock);
        }
    }
}
